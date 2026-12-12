import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashToken } from '../src/utils/tokens.js'
import {
    createTestPool,
    createUser,
    DEFAULT_PASSWORD,
    ensureSchema,
    sessionTokenFrom,
    silentLogger,
    TEST_DATABASE_URL,
} from './helpers.js'

const LOGIN = '/api/v1/auth/login'
const LOGOUT = '/api/v1/auth/logout'
const ME = '/api/v1/auth/me'

const suite = TEST_DATABASE_URL ? describe : describe.skip

suite('authentication (needs TEST_DATABASE_URL)', () => {
    const pool = createTestPool()
    // A fresh app has fresh rate-limit counters, so tests do not affect each other.
    const makeApp = (config) => createApp({ pool, logger: silentLogger, config })
    // An agent remembers cookies like a browser; the header is what the real frontend sends.
    const browser = (app) => request.agent(app).set('X-Requested-With', 'vmasms')
    const sessionCount = async (userId) =>
        Number((await pool.query('SELECT count(*) FROM sessions WHERE user_id = $1', [userId])).rows[0].count)

    beforeAll(() => ensureSchema(pool))
    afterAll(() => pool.end())

    describe('POST /auth/login', () => {
        it('signs in, returns the account (no hash) and sets a hardened cookie', async () => {
        const user = await createUser(pool, { permissions: ['reports.view'] })
        const res = await browser(makeApp()).post(LOGIN).send({ email: user.email, password: user.password })

        expect(res.status).toBe(200)
        expect(res.body.user).toEqual({
            id: user.id,
            fullName: expect.stringContaining('Test User'),
            email: user.email,
            role: 'staff',
            permissions: ['reports.view'],
        })
        expect(JSON.stringify(res.body)).not.toMatch(/argon2|password/i)

        const cookie = res.headers['set-cookie'][0]
        expect(cookie).toMatch(/^vmasms_session=/)
        expect(cookie).toContain('HttpOnly')
        expect(cookie).toContain('SameSite=Lax')
        expect(cookie).toContain('Path=/api')
        expect(cookie).not.toMatch(/Max-Age|Expires/i) // a session cookie
        expect(cookie).not.toContain('Secure') // plain http in development
        expect(res.headers['cache-control']).toBe('no-store')
        })

        it('marks the cookie Secure in production', async () => {
        const user = await createUser(pool)
        const res = await browser(makeApp({ nodeEnv: 'production' })).post(LOGIN).send({ email: user.email, password: user.password })
        expect(res.headers['set-cookie'][0]).toContain('Secure')
        })

        it('stores only a hash of the token', async () => {
        const user = await createUser(pool)
        const res = await browser(makeApp()).post(LOGIN).send({ email: user.email, password: user.password })
        const token = sessionTokenFrom(res)
        expect(token.length).toBeGreaterThan(40)
        const hashed = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [hashToken(token)])
        const raw = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [token])
        expect(hashed.rowCount).toBe(1)
        expect(raw.rowCount).toBe(0)
        })

        it('matches the email case-insensitively and ignores surrounding spaces', async () => {
        const tag = Math.random().toString(36).slice(2, 8) // unique per run: tests must not depend on a clean database
        const user = await createUser(pool, { email: `MixedCase.${tag}@Example.com` })
        const res = await browser(makeApp()).post(LOGIN).send({ email: `  mixedcase.${tag}@example.COM `, password: user.password })
        expect(res.status).toBe(200)
        })

        it('gives byte-identical 401s for unknown, wrong password, deactivated and invited accounts', async () => {
        const app = makeApp()
        const active = await createUser(pool)
        const deactivated = await createUser(pool, { isActive: false })
        const invited = await createUser(pool, { hasPassword: false })
        const attempts = [
            { email: 'nobody-here@example.com', password: DEFAULT_PASSWORD },
            { email: active.email, password: 'wrong-password-123' },
            { email: deactivated.email, password: DEFAULT_PASSWORD }, // correct password, but deactivated
            { email: invited.email, password: DEFAULT_PASSWORD },
        ]
        const bodies = []
        for (const body of attempts) {
            const res = await browser(app).post(LOGIN).send(body)
            expect(res.status).toBe(401)
            expect(res.headers['set-cookie']).toBeUndefined()
            bodies.push(JSON.stringify(res.body))
        }
        expect(new Set(bodies).size).toBe(1)
        expect(JSON.parse(bodies[0])).toEqual({
            status: 401,
            code: 'invalid_credentials',
            message: 'Incorrect email or password. Try again.',
            details: null,
        })
        })

        it('audits failures with the email but never the password', async () => {
        const secret = 'my-very-private-guess-1'
        const tag = Math.random().toString(36).slice(2, 8)
        const typed = `Audited.${tag}@Example.com`
        await browser(makeApp()).post(LOGIN).send({ email: typed, password: secret })
        const { rows } = await pool.query(
            `SELECT user_id, entity_type, details::text AS details FROM audit_logs
            WHERE action = 'auth.login_failed' AND details->>'email' = $1`,
            [typed.toLowerCase()],
        )
        expect(rows).toHaveLength(1)
        expect(rows[0].entity_type).toBe('user')
        expect(JSON.parse(rows[0].details)).toEqual({ email: typed.toLowerCase(), result: 'failed' })
        expect(rows[0].details).not.toContain(secret)
        })

        it('rejects bad input with 422 and field errors', async () => {
        const app = makeApp()
        const cases = [
            [{}, { email: 'Enter your email.', password: 'Enter your password.' }],
            [{ email: 'not-an-email', password: 'x' }, { email: 'Enter a valid email address.' }],
            [{ email: 'a@b.co', password: '' }, { password: 'Enter your password.' }],
            [{ email: 123, password: ['x'] }, { email: 'Enter your email.', password: 'Enter your password.' }],
            [{ email: 'a@b.co', password: 'x'.repeat(1001) }, { password: 'Enter your password.' }],
        ]
        for (const [body, expected] of cases) {
            const res = await browser(app).post(LOGIN).send(body)
            expect(res.status).toBe(422)
            expect(res.body.code).toBe('validation_failed')
            expect(res.body.details.fieldErrors).toEqual(expected)
        }
        })

        it('replaces an existing session on a new login (no session fixation)', async () => {
        const app = makeApp()
        const user = await createUser(pool)
        const agent = browser(app)
        const first = await agent.post(LOGIN).send({ email: user.email, password: user.password })
        const oldToken = sessionTokenFrom(first)
        const second = await agent.post(LOGIN).send({ email: user.email, password: user.password })
        expect(sessionTokenFrom(second)).not.toBe(oldToken)
        expect(await sessionCount(user.id)).toBe(1)
        const withOld = await request(app).get(ME).set('Cookie', `vmasms_session=${oldToken}`)
        expect(withOld.status).toBe(401)
        })
    })

    describe('rate limiting', () => {
        it('throttles one email after 5 failures, even for the correct password', async () => {
        const app = makeApp()
        const user = await createUser(pool)
        for (let i = 0; i < 5; i += 1) {
            const res = await browser(app).post(LOGIN).send({ email: user.email, password: `wrong-guess-${i}` })
            expect(res.status).toBe(401)
        }
        const blocked = await browser(app).post(LOGIN).send({ email: user.email, password: user.password })
        expect(blocked.status).toBe(429)
        expect(blocked.body.code).toBe('too_many_requests')
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
        expect(blocked.body).toEqual({
            status: 429,
            code: 'too_many_requests',
            message: 'Too many attempts. Please wait a few minutes and try again.',
            details: null,
        })
        })

        it('throttles unknown emails exactly the same way (reveals nothing)', async () => {
        const app = makeApp()
        const statuses = []
        for (let i = 0; i < 6; i += 1) {
            statuses.push((await browser(app).post(LOGIN).send({ email: 'ghost@example.com', password: `guess-${i}` })).status)
        }
        expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
        })

        it('throttles one IP after 20 failures across different emails', async () => {
        const app = makeApp()
        for (let i = 0; i < 20; i += 1) {
            const res = await browser(app).post(LOGIN).send({ email: `spray${i}@example.com`, password: 'wrong-guess-1' })
            expect(res.status).toBe(401)
        }
        const res = await browser(app).post(LOGIN).send({ email: 'spray-final@example.com', password: 'wrong-guess-1' })
        expect(res.status).toBe(429)
        })

        it('does not count successful sign-ins', async () => {
        const app = makeApp()
        const user = await createUser(pool)
        for (let i = 0; i < 10; i += 1) {
            const res = await browser(app).post(LOGIN).send({ email: user.email, password: user.password })
            expect(res.status).toBe(200)
        }
        })
    })

    describe('GET /auth/me and session lifetime', () => {
        async function signedIn(options) {
        const app = makeApp()
        const user = await createUser(pool, options)
        const agent = browser(app)
        const res = await agent.post(LOGIN).send({ email: user.email, password: user.password })
        return { app, agent, user, token: sessionTokenFrom(res) }
        }

        it('returns 401 with no cookie and with a garbage cookie', async () => {
        const app = makeApp()
        expect((await request(app).get(ME)).status).toBe(401)
        const junk = await request(app).get(ME).set('Cookie', 'vmasms_session=not-a-real-token')
        expect(junk.status).toBe(401)
        expect(junk.body.code).toBe('unauthenticated')
        })

        it('returns the signed-in account', async () => {
        const { agent, user } = await signedIn({ permissions: ['requests.view'] })
        const res = await agent.get(ME)
        expect(res.status).toBe(200)
        expect(res.body.user).toMatchObject({ id: user.id, email: user.email, role: 'staff', permissions: ['requests.view'] })
        expect(res.headers['cache-control']).toBe('no-store')
        })

        it('ends access on the very next request after deactivation', async () => {
        const { agent, user } = await signedIn()
        expect((await agent.get(ME)).status).toBe(200)
        await pool.query('UPDATE users SET is_active = false WHERE id = $1', [user.id])
        expect((await agent.get(ME)).status).toBe(401)
        })

        it('shows permission changes immediately', async () => {
        const { agent, user } = await signedIn()
        expect((await agent.get(ME)).body.user.permissions).toEqual([])
        await pool.query(`INSERT INTO user_permissions (user_id, permission) VALUES ($1, 'reports.view')`, [user.id])
        expect((await agent.get(ME)).body.user.permissions).toEqual(['reports.view'])
        })

        it('always grants administrators users.manage and settings.manage', async () => {
        const { agent } = await signedIn({ role: 'administrator' })
        expect((await agent.get(ME)).body.user.permissions).toEqual(['settings.manage', 'users.manage'])
        })

        it('rejects a session idle for longer than the idle timeout', async () => {
        const { agent, user } = await signedIn()
        await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '31 minutes' WHERE user_id = $1`, [user.id])
        expect((await agent.get(ME)).status).toBe(401)
        })

        it('rejects a session past its absolute expiry, however recently it was used', async () => {
        const { agent, user } = await signedIn()
        await pool.query(
            `UPDATE sessions SET created_at = now() - interval '1 day', expires_at = now() - interval '1 second' WHERE user_id = $1`,
            [user.id],
        )
        expect((await agent.get(ME)).status).toBe(401)
        })

        it('slides the idle window forward, but writes at most once a minute', async () => {
        const { agent, user } = await signedIn()
        const lastSeen = async () => (await pool.query('SELECT last_seen_at FROM sessions WHERE user_id = $1', [user.id])).rows[0].last_seen_at

        await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '10 seconds' WHERE user_id = $1`, [user.id])
        const recent = await lastSeen()
        await agent.get(ME)
        expect((await lastSeen()).getTime()).toBe(recent.getTime()) // too soon: untouched

        await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '5 minutes' WHERE user_id = $1`, [user.id])
        await agent.get(ME)
        expect(Date.now() - (await lastSeen()).getTime()).toBeLessThan(60_000) // refreshed
        })

        it('honours custom session settings from the configuration', async () => {
        const app = makeApp({ sessionIdleMinutes: 1 })
        const user = await createUser(pool)
        const agent = browser(app)
        await agent.post(LOGIN).send({ email: user.email, password: user.password })
        await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '2 minutes' WHERE user_id = $1`, [user.id])
        expect((await agent.get(ME)).status).toBe(401)
        })
    })

    describe('POST /auth/logout', () => {
        it('ends the session, clears the cookie and works with it afterwards', async () => {
        const app = makeApp()
        const user = await createUser(pool)
        const agent = browser(app)
        const login = await agent.post(LOGIN).send({ email: user.email, password: user.password })
        const token = sessionTokenFrom(login)

        const out = await agent.post(LOGOUT)
        expect(out.status).toBe(200)
        expect(out.body).toEqual({ ok: true })
        expect(out.headers['set-cookie'][0]).toMatch(/vmasms_session=;/)
        expect(await sessionCount(user.id)).toBe(0)

        // Even a copy of the old cookie is useless now
        const replay = await request(app).get(ME).set('Cookie', `vmasms_session=${token}`)
        expect(replay.status).toBe(401)
        })

        it('succeeds even when nobody is signed in', async () => {
        const res = await browser(makeApp()).post(LOGOUT)
        expect(res.status).toBe(200)
        })
    })

    describe('CSRF protection and headers', () => {
        it('blocks state-changing requests without the custom header', async () => {
        const app = makeApp()
        const user = await createUser(pool)
        for (const path of [LOGIN, LOGOUT]) {
            const res = await request(app).post(path).send({ email: user.email, password: user.password })
            expect(res.status).toBe(403)
            expect(res.body.code).toBe('csrf_failed')
        }
        expect(await sessionCount(user.id)).toBe(0)
        })

        it('blocks a wrong header value, but never needs the header for GET', async () => {
        const app = makeApp()
        const wrong = await request(app).post(LOGOUT).set('X-Requested-With', 'XMLHttpRequest')
        expect(wrong.status).toBe(403)
        expect((await request(app).get(ME)).status).toBe(401) // reached auth, not blocked by CSRF
        })

        it('sends standard security headers', async () => {
        const res = await request(makeApp()).get(ME)
        expect(res.headers['x-content-type-options']).toBe('nosniff')
        expect(res.headers['x-frame-options']).toBeDefined()
        expect(res.headers['x-powered-by']).toBeUndefined()
        })
    })
})
