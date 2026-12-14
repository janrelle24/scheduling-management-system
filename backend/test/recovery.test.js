import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashToken } from '../src/utils/tokens.js'
import {
capturingLogger,
createAuthToken,
createTestPool,
createUser,
DEFAULT_PASSWORD,
ensureSchema,
lastLinkToken,
TEST_DATABASE_URL,
} from './helpers.js'

const FORGOT = '/api/v1/auth/forgot-password'
const CHECK = '/api/v1/auth/check-reset-token'
const RESET = '/api/v1/auth/reset-password'
const LOGIN = '/api/v1/auth/login'
const ME = '/api/v1/auth/me'
const suite = TEST_DATABASE_URL ? describe : describe.skip
const NEW_PASSWORD = 'a-brand-new-passphrase'

suite('account recovery and invitations (needs TEST_DATABASE_URL)', () => {
const pool = createTestPool()
const capture = capturingLogger()
// Every app has its own rate-limit counters, so tests that are not about limits use a fresh one.
const makeApp = (config = {}, logger = capture.logger) => createApp({ pool, logger, config: { devLogAccountLinks: true, ...config } })
const post = (app, path, body) => request(app).post(path).set('X-Requested-With', 'vmasms').send(body)
const tokensOf = async (userId) => (await pool.query('SELECT * FROM auth_tokens WHERE user_id = $1 ORDER BY created_at', [userId])).rows
const hashOf = async (userId) => (await pool.query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0].password_hash
const login = (app, email, password) => post(app, LOGIN, { email, password })
let admin

beforeAll(async () => {
await ensureSchema(pool)
admin = await createUser(pool, { role: 'administrator' })
})
afterAll(() => pool.end())

describe('POST /auth/forgot-password', () => {
it('answers identically for unknown, deactivated, active and invited accounts', async () => {
    const app = makeApp()
    const active = await createUser(pool)
    const inactive = await createUser(pool, { isActive: false })
    const invited = await createUser(pool, { hasPassword: false })
    const responses = []
    for (const email of ['nobody-at-all@example.com', inactive.email, active.email, invited.email]) {
    const res = await post(app, FORGOT, { email })
    expect(res.status).toBe(200)
    responses.push(JSON.stringify(res.body))
    }
    expect(new Set(responses)).toEqual(new Set(['{"ok":true}']))
})

it('creates a link only for active accounts (an invited one included), and delivers it', async () => {
    const app = makeApp()
    const active = await createUser(pool)
    const inactive = await createUser(pool, { isActive: false })
    const invited = await createUser(pool, { hasPassword: false })
    for (const user of [active, inactive, invited]) await post(app, FORGOT, { email: user.email })

    expect(await tokensOf(active.id)).toHaveLength(1)
    expect(await tokensOf(invited.id)).toHaveLength(1)
    expect(await tokensOf(inactive.id)).toHaveLength(0)

    const [row] = await tokensOf(active.id)
    expect(row).toMatchObject({ purpose: 'password_reset', used_at: null })
    const minutes = (new Date(row.expires_at) - Date.now()) / 60_000
    expect(minutes).toBeGreaterThan(59)
    expect(minutes).toBeLessThanOrEqual(60)

    const token = lastLinkToken(capture.lines, active.email)
    expect(row.token_hash).toBe(hashToken(token)) // only the hash is stored
    expect(lastLinkToken(capture.lines, inactive.email)).toBeNull() // nothing was "sent" to the deactivated address
})

it('matches the email ignoring letter case and surrounding spaces', async () => {
    const user = await createUser(pool, { email: `Mixed.${Math.random().toString(36).slice(2, 7)}@Example.com` })
    await post(makeApp(), FORGOT, { email: `  ${user.email.toUpperCase()} ` })
    expect(await tokensOf(user.id)).toHaveLength(1)
})

it('a newer link replaces the older one', async () => {
    const app = makeApp()
    const user = await createUser(pool)
    await post(app, FORGOT, { email: user.email })
    const first = lastLinkToken(capture.lines, user.email)
    await post(app, FORGOT, { email: user.email })
    const second = lastLinkToken(capture.lines, user.email)
    expect(second).not.toBe(first)
    expect(await tokensOf(user.id)).toHaveLength(1)
    expect((await post(app, CHECK, { token: first })).body).toEqual({ valid: false })
    expect((await post(app, CHECK, { token: second })).body).toEqual({ valid: true })
})

it('a malformed or missing email is a 422 with the frontend messages', async () => {
    const app = makeApp()
    expect((await post(app, FORGOT, { email: 'nope' })).body.details.fieldErrors).toEqual({ email: 'Enter a valid email address.' })
    expect((await post(app, FORGOT, { email: '   ' })).body.details.fieldErrors).toEqual({ email: 'Enter your work email.' })
    expect((await post(app, FORGOT, {})).body.details.fieldErrors).toEqual({ email: 'Enter your work email.' })
})

it('without email configured, no link is logged anywhere', async () => {
    const quiet = capturingLogger()
    const user = await createUser(pool)
    await post(makeApp({ devLogAccountLinks: false }, quiet.logger), FORGOT, { email: user.email })
    expect(JSON.stringify(quiet.lines)).not.toContain('reset-password?token')
    expect(await tokensOf(user.id)).toHaveLength(1) // the link exists; it just was not delivered
})

it('needs the CSRF header like every write', async () => {
    const res = await request(makeApp()).post(FORGOT).send({ email: 'a@b.co' })
    expect(res.status).toBe(403)
})
})

describe('rate limits', () => {
it('3 requests per hour per email, and unknown emails are throttled exactly the same', async () => {
    const app = makeApp()
    const known = await createUser(pool)
    for (const email of [known.email, 'ghost-address@example.com']) {
    const statuses = []
    for (let i = 0; i < 4; i += 1) statuses.push((await post(app, FORGOT, { email })).status)
    expect(statuses).toEqual([200, 200, 200, 429])
    }
    const blocked = await post(app, FORGOT, { email: known.email })
    expect(blocked.body).toEqual({ status: 429, code: 'too_many_requests', message: 'Too many attempts. Please wait a few minutes and try again.', details: null })
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
})

it('10 requests per 15 minutes per IP, across different emails', async () => {
    const app = makeApp()
    for (let i = 0; i < 10; i += 1) expect((await post(app, FORGOT, { email: `spray${i}@example.com` })).status).toBe(200)
    expect((await post(app, FORGOT, { email: 'one-more@example.com' })).status).toBe(429)
})

it('checking and using links: 20 per 15 minutes per IP', async () => {
    const app = makeApp()
    for (let i = 0; i < 20; i += 1) expect((await post(app, CHECK, { token: `guess-${i}` })).status).toBe(200)
    expect((await post(app, CHECK, { token: 'guess-final' })).status).toBe(429)
    expect((await post(app, RESET, { token: 'guess', newPassword: NEW_PASSWORD })).status).toBe(429) // same budget
})
})

describe('POST /auth/check-reset-token', () => {
it('true for a good link; false, with HTTP 200, for every kind of bad one', async () => {
    const app = makeApp()
    const user = await createUser(pool)
    const inactive = await createUser(pool, { isActive: false })
    const good = await createAuthToken(pool, { userId: user.id })
    const expired = await createAuthToken(pool, { userId: user.id, expiresInMinutes: -30 })
    const used = await createAuthToken(pool, { userId: user.id, used: true })
    const ofInactive = await createAuthToken(pool, { userId: inactive.id })

    expect((await post(app, CHECK, { token: good })).body).toEqual({ valid: true })
    for (const token of [expired, used, ofInactive, 'made-up-token', '', undefined]) {
    const res = await post(app, CHECK, token === undefined ? {} : { token })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ valid: false })
    }
})

it('rejects a token that is not text, and never puts it in a URL', async () => {
    const app = makeApp()
    expect((await post(app, CHECK, { token: { $ne: 1 } })).status).toBe(422)
    expect((await request(app).get(`${CHECK}?token=x`)).status).toBe(404) // there is no GET version
})
})

describe('POST /auth/reset-password', () => {
it('sets the new password, spends the link, ends every session and audits it (without secrets)', async () => {
    const app = makeApp()
    const user = await createUser(pool)
    const agent = request.agent(app).set('X-Requested-With', 'vmasms')
    await agent.post(LOGIN).send({ email: user.email, password: user.password })
    expect((await agent.get(ME)).status).toBe(200)

    const token = await createAuthToken(pool, { userId: user.id })
    const other = await createAuthToken(pool, { userId: user.id }) // a second, unused link of the same account
    const res = await post(app, RESET, { token, newPassword: NEW_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
    expect(res.headers['set-cookie']).toBeUndefined() // resetting does not sign you in

    expect(await hashOf(user.id)).toMatch(/^\$argon2id\$/)
    expect(await hashOf(user.id)).not.toContain(NEW_PASSWORD)
    expect((await login(app, user.email, NEW_PASSWORD)).status).toBe(200)
    expect((await login(app, user.email, user.password)).status).toBe(401) // the old password is gone
    expect((await agent.get(ME)).status).toBe(401) // the old session was ended

    expect((await post(app, RESET, { token, newPassword: 'another-passphrase-xyz' })).status).toBe(400) // single use
    expect((await post(app, CHECK, { token })).body).toEqual({ valid: false })
    expect((await post(app, CHECK, { token: other })).body).toEqual({ valid: false }) // the other link died too

    const { rows } = await pool.query(`SELECT user_id, entity_id, details::text AS details FROM audit_logs WHERE action = 'auth.password_changed' AND user_id = $1`, [user.id])
    expect(rows).toHaveLength(1)
    expect(rows[0].entity_id).toBe(user.id)
    expect(JSON.parse(rows[0].details)).toEqual({ via: 'reset' })
    expect(rows[0].details).not.toContain(NEW_PASSWORD)
    expect(rows[0].details).not.toContain(token)
})

it('an invited person chooses a first password through the same endpoint (full flow through the API)', async () => {
    const app = makeApp()
    const adminAgent = request.agent(app).set('X-Requested-With', 'vmasms')
    await adminAgent.post(LOGIN).send({ email: admin.email, password: admin.password })
    const email = `invited-${Math.random().toString(36).slice(2, 8)}@example.com`
    const created = await adminAgent.post('/api/v1/users').send({ fullName: 'Invited Person', email, role: 'staff', permissions: ['requests.view'] })
    expect(created.status).toBe(201)

    expect((await login(app, email, NEW_PASSWORD)).status).toBe(401) // cannot sign in yet
    const token = lastLinkToken(capture.lines, email)
    expect((await post(app, CHECK, { token })).body).toEqual({ valid: true })
    expect((await post(app, RESET, { token, newPassword: NEW_PASSWORD })).status).toBe(200)

    const signedIn = await login(app, email, NEW_PASSWORD)
    expect(signedIn.status).toBe(200)
    expect(signedIn.body.user).toMatchObject({ email, role: 'staff', permissions: ['requests.view'] })
    const audit = await pool.query(`SELECT details FROM audit_logs WHERE action = 'auth.password_changed' AND user_id = $1`, [created.body.user.id])
    expect(audit.rows[0].details).toEqual({ via: 'invitation' })
})

it('checks the LINK before the password rule, and a weak password does not spend the link', async () => {
    const app = makeApp()
    const user = await createUser(pool)
    const token = await createAuthToken(pool, { userId: user.id })

    const badLink = await post(app, RESET, { token: 'unknown-link', newPassword: 'short' })
    expect(badLink.status).toBe(400) // not 422: a bad link learns nothing about the password rule
    expect(badLink.body.code).toBe('invalid_token')

    const weak = await post(app, RESET, { token, newPassword: 'short' })
    expect(weak.status).toBe(422)
    expect(weak.body.details.fieldErrors).toEqual({ newPassword: 'Use at least 12 characters.' })
    expect((await post(app, RESET, { token, newPassword: 'x'.repeat(129) })).body.details.fieldErrors).toEqual({ newPassword: 'Use 128 characters or fewer.' })
    expect((await post(app, RESET, { token })).body.details.fieldErrors.newPassword).toBe('Use at least 12 characters.') // missing
    expect((await post(app, CHECK, { token })).body).toEqual({ valid: true }) // still usable
    expect(await hashOf(user.id)).toMatch(/^\$argon2id\$/)
    expect((await login(app, user.email, user.password)).status).toBe(200) // password unchanged
})

it('accepts exactly 12 and exactly 128 characters', async () => {
    const app = makeApp()
    for (const length of [12, 128]) {
    const user = await createUser(pool)
    const token = await createAuthToken(pool, { userId: user.id })
    const password = 'p'.repeat(length)
    expect((await post(app, RESET, { token, newPassword: password })).status).toBe(200)
    expect((await login(app, user.email, password)).status).toBe(200)
    }
})

it('unknown, expired, used, deactivated-owner and empty links are indistinguishable (400 invalid_token)', async () => {
    const app = makeApp()
    const user = await createUser(pool)
    const inactive = await createUser(pool, { isActive: false })
    const tokens = [
    'made-up',
    '',
    await createAuthToken(pool, { userId: user.id, expiresInMinutes: -30 }),
    await createAuthToken(pool, { userId: user.id, used: true }),
    await createAuthToken(pool, { userId: inactive.id }),
    ]
    const bodies = new Set()
    for (const token of tokens) {
    const res = await post(app, RESET, { token, newPassword: NEW_PASSWORD })
    expect(res.status).toBe(400)
    bodies.add(JSON.stringify(res.body))
    }
    const missing = await post(app, RESET, { newPassword: NEW_PASSWORD })
    expect(missing.status).toBe(400)
    bodies.add(JSON.stringify(missing.body))
    expect(bodies.size).toBe(1)
    expect([...bodies][0]).toBe(JSON.stringify({ status: 400, code: 'invalid_token', message: 'This reset link is invalid or has expired.', details: null }))
    expect((await login(app, user.email, user.password)).status).toBe(200) // nothing changed
})

it('a link that is spent by someone else while this request is in progress is refused (a link works once)', async () => {
    const app = makeApp()
    const user = await createUser(pool)
    const token = await createAuthToken(pool, { userId: user.id })
    const before = await hashOf(user.id)

    const other = await pool.connect() // plays "another request using the same link at the same moment"
    try {
    await other.query('BEGIN')
    await other.query('SELECT 1 FROM auth_tokens WHERE token_hash = $1 FOR UPDATE', [hashToken(token)])

    let finished = false
    const pending = post(app, RESET, { token, newPassword: NEW_PASSWORD }).then((res) => {
        finished = true
        return res
    })
    await new Promise((resolve) => setTimeout(resolve, 600)) // it passed the "is it usable?" check and is waiting to spend it
    expect(finished).toBe(false)

    await other.query('UPDATE auth_tokens SET used_at = now() WHERE token_hash = $1', [hashToken(token)])
    await other.query('COMMIT')

    const res = await pending
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('invalid_token')
    expect(await hashOf(user.id)).toBe(before) // the password was NOT changed by the loser
    } finally {
    other.release()
    }
})

it('rolls back everything if the audit entry cannot be written (the link stays usable)', async () => {
    const app = makeApp()
    const user = await createUser(pool)
    const token = await createAuthToken(pool, { userId: user.id })
    const before = await hashOf(user.id)
    await pool.query(`CREATE OR REPLACE FUNCTION test_fail_pw_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END; $$ LANGUAGE plpgsql`)
    await pool.query(`CREATE TRIGGER test_fail_pw_audit BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.action = 'auth.password_changed') EXECUTE FUNCTION test_fail_pw_audit()`)
    try {
    expect((await post(app, RESET, { token, newPassword: NEW_PASSWORD })).status).toBe(500)
    } finally {
    await pool.query('DROP TRIGGER test_fail_pw_audit ON audit_logs')
    await pool.query('DROP FUNCTION test_fail_pw_audit()')
    }
    expect(await hashOf(user.id)).toBe(before)
    expect((await post(app, CHECK, { token })).body).toEqual({ valid: true })
    expect((await post(app, RESET, { token, newPassword: NEW_PASSWORD })).status).toBe(200)
})

it('needs the CSRF header', async () => {
    expect((await request(makeApp()).post(RESET).send({ token: 'x', newPassword: NEW_PASSWORD })).status).toBe(403)
})
})
})
