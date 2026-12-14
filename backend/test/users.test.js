import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashToken } from '../src/utils/tokens.js'
import {
    capturingLogger,
    createTestPool,
    createUser,
    DEFAULT_PASSWORD,
    ensureSchema,
    lastLinkToken,
    silentLogger,
    TEST_DATABASE_URL,
} from './helpers.js'

const USERS = '/api/v1/users'
const LOGIN = '/api/v1/auth/login'
const ME = '/api/v1/auth/me'
const suite = TEST_DATABASE_URL ? describe : describe.skip
const uniqueEmail = (prefix = 'person') => `${prefix}-${Math.random().toString(36).slice(2, 9)}@example.com`

suite('staff accounts API (needs TEST_DATABASE_URL)', () => {
    const pool = createTestPool()
    const { logger, lines } = capturingLogger()
    const app = createApp({ pool, logger, config: { devLogAccountLinks: true } })
    const browser = () => request.agent(app).set('X-Requested-With', 'vmasms')
    let admin, staff, adminAgent, staffAgent

    async function signIn(user, application = app) {
        const agent = request.agent(application).set('X-Requested-With', 'vmasms')
        const res = await agent.post(LOGIN).send({ email: user.email, password: user.password })
        expect(res.status).toBe(200)
        return agent
    }
    const rowOf = async (id) => (await pool.query('SELECT * FROM users WHERE id = $1', [id])).rows[0]
    const permsOf = async (id) => (await pool.query('SELECT permission FROM user_permissions WHERE user_id = $1 ORDER BY permission', [id])).rows.map((r) => r.permission)
    const audits = async (action, entityId) =>
        (await pool.query('SELECT user_id, details, entity_type, entity_id FROM audit_logs WHERE action = $1 AND entity_id = $2 ORDER BY created_at', [action, entityId])).rows
    const auditCount = async () => Number((await pool.query('SELECT count(*) FROM audit_logs')).rows[0].count)
    // The last-administrator rule counts ALL active administrators, so tests of it first switch everyone else off.
    const onlyTheseAdministrators = (...ids) =>
        pool.query(`UPDATE users SET is_active = (id = ANY($1::uuid[])) WHERE role = 'administrator'`, [ids])
    const make = (agent, overrides = {}) =>
        agent.post(USERS).send({ fullName: 'Ana Lopez', email: uniqueEmail('ana'), role: 'staff', permissions: ['requests.view'], ...overrides })

    beforeAll(async () => {
        await ensureSchema(pool)
        admin = await createUser(pool, { role: 'administrator' })
        staff = await createUser(pool)
        adminAgent = await signIn(admin)
        staffAgent = await signIn(staff)
    })
    beforeEach(() => pool.query('UPDATE users SET is_active = true WHERE id = $1', [admin.id]))
    afterAll(() => pool.end())

describe('access control', () => {
    it('401 signed out, 403 for staff without users.manage (audited), 200 for an administrator', async () => {
        expect((await browser().get(USERS)).status).toBe(401)
        const denied = await staffAgent.get(USERS)
        expect(denied.status).toBe(403)
        const { rows } = await pool.query(`SELECT details FROM audit_logs WHERE action = 'security.access_denied' AND user_id = $1 ORDER BY created_at DESC LIMIT 1`, [staff.id])
        expect(rows[0].details).toEqual({ method: 'GET', path: USERS, required: ['users.manage'] })
        const ok = await adminAgent.get(USERS)
        expect(ok.status).toBe(200)
        expect(ok.headers['cache-control']).toBe('no-store')
    })

    it('every endpoint is guarded, and a refused write changes nothing', async () => {
        const target = await createUser(pool)
        const before = await rowOf(target.id)
        const calls = [
            staffAgent.get(`${USERS}/${target.id}`),
            staffAgent.post(USERS).send({ fullName: 'Nope Nope', email: uniqueEmail(), role: 'staff', permissions: [] }),
            staffAgent.patch(`${USERS}/${target.id}`).send({ isActive: false }),
        ]
        for (const res of await Promise.all(calls)) expect(res.status).toBe(403)
        expect(await rowOf(target.id)).toEqual(before)
        for (const res of [await browser().post(USERS).send({}), await browser().patch(`${USERS}/${target.id}`).send({})]) expect(res.status).toBe(401)
    })

    it('the permission, not the role, decides', async () => {
      const delegated = await createUser(pool, { permissions: ['users.manage'] }) // set directly in the database
        expect((await (await signIn(delegated)).get(USERS)).status).toBe(200)
    })

    it('a write without the CSRF header is blocked', async () => {
        const res = await request.agent(app).post(USERS).send({})
        expect(res.status).toBe(403)
        expect(res.body.code).toBe('csrf_failed')
    })
})

describe('GET /users and /users/:id', () => {
    it('lists every account, deactivated ones too, with effective permissions and never a hash', async () => {
        const inactive = await createUser(pool, { isActive: false, permissions: ['reports.view'] })
        const res = await adminAgent.get(USERS)
        expect(res.body.total).toBe(res.body.items.length)
        const found = res.body.items.find((item) => item.id === inactive.id)
        expect(found).toEqual({ id: inactive.id, fullName: expect.any(String), email: inactive.email, role: 'staff', isActive: false, permissions: ['reports.view'] })
        const adminItem = res.body.items.find((item) => item.id === admin.id)
        expect(adminItem.permissions).toEqual(['settings.manage', 'users.manage']) // an administrator's fixed ones
        expect(JSON.stringify(res.body)).not.toMatch(/password|hash|argon2/i)
    })

    it('GET one account; 404 for an unknown or malformed id', async () => {
        const res = await adminAgent.get(`${USERS}/${staff.id}`)
        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({ id: staff.id, email: staff.email, role: 'staff', isActive: true })
        for (const id of ['11111111-1111-4111-8111-111111111111', 'not-a-uuid', '1; DROP TABLE users']) {
            const missing = await adminAgent.get(`${USERS}/${encodeURIComponent(id)}`)
            expect(missing.status).toBe(404)
            expect(missing.body.code).toBe('not_found')
        }
    })
})

describe('POST /users (create and invite)', () => {
    it('creates the account without a password, stores only a hash of the invitation, and audits it', async () => {
        const email = uniqueEmail('ana')
        const res = await make(adminAgent, {
            fullName: '  Ana    Lopez ',
            email: `  ${email.toUpperCase()} `,
            permissions: ['reports.view', 'requests.view', 'appointments.view', 'requests.view'],
        })
        expect(res.status).toBe(201)
        expect(res.body).toEqual({
            user: { id: expect.any(String), fullName: 'Ana Lopez', email, role: 'staff', isActive: true, permissions: ['appointments.view', 'reports.view', 'requests.view'] },
            invitation: 'queued',
        })
        expect(JSON.stringify(res.body)).not.toMatch(/token|link|reset-password/i) // the link is never in the response

        const id = res.body.user.id
        const row = await rowOf(id)
        expect(row.password_hash).toBeNull() // cannot sign in until they choose one
        expect(row.is_active).toBe(true)
        expect(await permsOf(id)).toEqual(['appointments.view', 'reports.view', 'requests.view'])

        const token = lastLinkToken(lines, email) // what the "DEV ONLY" log line carries
        expect(token).toBeTruthy()
        const stored = (await pool.query('SELECT * FROM auth_tokens WHERE user_id = $1', [id])).rows
        expect(stored).toHaveLength(1)
        expect(stored[0]).toMatchObject({ purpose: 'invitation', token_hash: hashToken(token), used_at: null })
        expect(JSON.stringify(stored)).not.toContain(token) // only the hash is stored
        const hours = (new Date(stored[0].expires_at) - Date.now()) / 3_600_000
        expect(hours).toBeGreaterThan(71.9)
        expect(hours).toBeLessThanOrEqual(72)

        const [audit] = await audits('user.created', id)
        expect(audit).toMatchObject({ user_id: admin.id, entity_type: 'user', details: { targetName: 'Ana Lopez', role: 'staff' } })
        expect(JSON.stringify(audit.details)).not.toContain(token)
    })

    it('an administrator also gets users.manage and settings.manage stored', async () => {
        const res = await make(adminAgent, { role: 'administrator', permissions: ['audit_logs.view'] })
        expect(res.status).toBe(201)
        expect(res.body.user.permissions).toEqual(['audit_logs.view', 'settings.manage', 'users.manage'])
        expect(await permsOf(res.body.user.id)).toEqual(['audit_logs.view', 'settings.manage', 'users.manage'])
    })

    it('permissions are optional (none)', async () => {
        const res = await make(adminAgent, { permissions: undefined })
        expect(res.status).toBe(201)
        expect(res.body.user.permissions).toEqual([])
    })

    it('the invited person cannot sign in yet (same 401 as any failure)', async () => {
        const email = uniqueEmail('wait')
        await make(adminAgent, { email })
        const res = await browser().post(LOGIN).send({ email, password: DEFAULT_PASSWORD })
        expect(res.status).toBe(401)
        expect(res.body.code).toBe('invalid_credentials')
    })

    it('does not log the link when email is not configured (and says so), still creates the account', async () => {
        const quiet = capturingLogger()
        const productionLike = createApp({ pool, logger: quiet.logger, config: { devLogAccountLinks: false } })
        const agent = await signIn(admin, productionLike)
        const email = uniqueEmail('quiet')
        const res = await make(agent, { email })
        expect(res.status).toBe(201)
        const text = JSON.stringify(quiet.lines)
        expect(text).not.toContain('reset-password?token')
        expect(quiet.lines.some((line) => /NOT delivered/.test(line.msg))).toBe(true)
        expect((await pool.query('SELECT 1 FROM auth_tokens WHERE user_id = $1', [res.body.user.id])).rowCount).toBe(1)
    })

    it('rejects a duplicate email in any letter case, deactivated accounts included (409)', async () => {
        const first = await make(adminAgent)
        const again = await make(adminAgent, { email: first.body.user.email.toUpperCase() })
        expect(again.status).toBe(409)
        expect(again.body).toEqual({
            status: 409,
            code: 'duplicate_email',
            message: 'An account with this email already exists.',
            details: { fieldErrors: { email: 'An account with this email already exists.' } },
        })
        const inactive = await createUser(pool, { isActive: false })
        expect((await make(adminAgent, { email: inactive.email })).status).toBe(409)
    })

    const cases = [
        ['name too short', { fullName: 'A' }, { fullName: 'Enter the full name.' }],
        ['name only spaces', { fullName: '    ' }, { fullName: 'Enter the full name.' }],
        ['name too long', { fullName: 'x'.repeat(151) }, { fullName: 'Use 150 characters or fewer.' }],
        ['email empty', { email: '' }, { email: 'Enter the work email.' }],
        ['email missing', { email: undefined }, { email: 'Enter the work email.' }],
        ['email malformed', { email: 'not-an-email' }, { email: 'Enter a valid work email.' }],
        ['email too long', { email: `${'x'.repeat(250)}@example.com` }, { email: 'Enter a valid work email.' }],
        ['unknown role', { role: 'boss' }, { role: 'Choose a role.' }],
        ['role missing', { role: undefined }, { role: 'Choose a role.' }],
        ['name not text', { fullName: 42 }, { fullName: 'Enter the full name.' }],
        ['several problems at once', { fullName: '', email: 'x', role: 'z' }, { fullName: 'Enter the full name.', email: 'Enter a valid work email.', role: 'Choose a role.' }],
    ]
    it.each(cases)('validation: %s -> 422', async (name, overrides, expected) => {
        const before = Number((await pool.query('SELECT count(*) FROM users')).rows[0].count)
        const res = await make(adminAgent, overrides)
        expect(res.status).toBe(422)
        expect(res.body.code).toBe('validation_failed')
        expect(res.body.details.fieldErrors).toEqual(expected)
        expect(Number((await pool.query('SELECT count(*) FROM users')).rows[0].count)).toBe(before)
    })

    it.each([
        ['staff with audit_logs.view', 'staff', ['audit_logs.view'], ['audit_logs.view']],
        ['staff with users.manage', 'staff', ['users.manage'], ['users.manage']],
        ['staff with settings.manage', 'staff', ['settings.manage'], ['settings.manage']],
        ['an unknown permission', 'staff', ['requests.view', 'everything.do'], ['everything.do']],
        ['an administrator with an unknown permission', 'administrator', ['bogus'], ['bogus']],
    ])('invalid_permission: %s -> 422', async (name, role, permissions, invalid) => {
        const res = await make(adminAgent, { role, permissions })
        expect(res.status).toBe(422)
        expect(res.body).toMatchObject({
            code: 'invalid_permission',
            message: 'Invalid role or permission assignment.',
            details: { fieldErrors: { permissions: 'One or more permissions cannot be given to this role.' }, invalid },
        })
    })

    it('checks the duplicate email before the permissions (same order as the simulated service)', async () => {
        const first = await make(adminAgent)
        const res = await make(adminAgent, { email: first.body.user.email, permissions: ['users.manage'] })
        expect(res.status).toBe(409)
    })

    it('never crashes on strange bodies', async () => {
        for (const body of [{}, [], { permissions: 'all' }, { fullName: null, email: null, role: null }, { permissions: [1, 2] }]) {
            const res = await adminAgent.post(USERS).set('Content-Type', 'application/json').send(JSON.stringify(body))
            expect(res.status, JSON.stringify(body)).toBe(422)
        }
    })

    it('creates nothing at all if the audit entry cannot be written', async () => {
        const email = uniqueEmail('rollback')
        await pool.query(`CREATE OR REPLACE FUNCTION test_fail_user_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END; $$ LANGUAGE plpgsql`)
        await pool.query(`CREATE TRIGGER test_fail_user_audit BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.action = 'user.created') EXECUTE FUNCTION test_fail_user_audit()`)
        try {
            const res = await make(adminAgent, { email })
            expect(res.status).toBe(500)
        } finally {
            await pool.query('DROP TRIGGER test_fail_user_audit ON audit_logs')
            await pool.query('DROP FUNCTION test_fail_user_audit()')
        }
        expect((await pool.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount).toBe(0)
        expect((await make(adminAgent, { email })).status).toBe(201) // and the address is still free
    })
})

  describe('PATCH /users/:id', () => {
    it('saves name, role and permissions together, audits each kind of change, and applies at once', async () => {
        const target = await createUser(pool, { permissions: ['requests.view'] })
        const targetAgent = await signIn(target)
        const res = await adminAgent.patch(`${USERS}/${target.id}`).send({
            fullName: '  Maria   Santos ',
            role: 'administrator',
            permissions: ['audit_logs.view', 'requests.view'],
        })
        expect(res.status).toBe(200)
        expect(res.body.changed).toBe(true)
        expect(res.body.user).toMatchObject({ fullName: 'Maria Santos', role: 'administrator', isActive: true })
        expect(res.body.user.permissions).toEqual(['audit_logs.view', 'requests.view', 'settings.manage', 'users.manage'])

        const [updated] = await audits('user.updated', target.id)
        expect(updated.details).toMatchObject({
            targetName: 'Maria Santos',
            changes: { fullName: { to: 'Maria Santos' }, role: { from: 'staff', to: 'administrator' } },
        })
        const [perms] = await audits('user.permissions_changed', target.id)
        expect(perms.details).toEqual({ targetName: 'Maria Santos', added: ['audit_logs.view', 'settings.manage', 'users.manage'], removed: [] })

        // the person's very next request already reflects it (no new sign-in needed)
        const me = await targetAgent.get(ME)
        expect(me.body.user).toMatchObject({ role: 'administrator', fullName: 'Maria Santos' })
        expect(me.body.user.permissions).toContain('audit_logs.view')
    })

    it('only the name: permissions stay exactly as they were', async () => {
        const target = await createUser(pool, { permissions: ['reports.view', 'reports.export'] })
        const res = await adminAgent.patch(`${USERS}/${target.id}`).send({ fullName: 'Renamed Person' })
        expect(res.status).toBe(200)
        expect(await permsOf(target.id)).toEqual(['reports.export', 'reports.view'])
        expect((await audits('user.permissions_changed', target.id)).length).toBe(0)
    })

    it('a save that changes nothing says so and writes no audit entry', async () => {
        const target = await createUser(pool, { permissions: ['requests.view'] })
        const current = (await adminAgent.get(`${USERS}/${target.id}`)).body
        const before = await auditCount()
        const res = await adminAgent.patch(`${USERS}/${target.id}`).send({ fullName: current.fullName, role: 'staff', permissions: ['requests.view'], isActive: true })
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ user: current, changed: false })
        expect(await auditCount()).toBe(before)
    })

    it('refuses permissions the (new) role may not hold', async () => {
        const target = await createUser(pool, { role: 'administrator', permissions: ['audit_logs.view'] })
        await onlyTheseAdministrators(admin.id, target.id)
        const res = await adminAgent.patch(`${USERS}/${target.id}`).send({ role: 'staff', permissions: ['audit_logs.view'] })
        expect(res.status).toBe(422)
        expect(res.body.code).toBe('invalid_permission')
        expect((await rowOf(target.id)).role).toBe('administrator') // unchanged
        const ok = await adminAgent.patch(`${USERS}/${target.id}`).send({ role: 'staff', permissions: ['reports.view'] })
        expect(ok.status).toBe(200)
        expect(ok.body.user.permissions).toEqual(['reports.view'])
    })

    it('the email cannot be changed through the API', async () => {
        const target = await createUser(pool)
        const only = await adminAgent.patch(`${USERS}/${target.id}`).send({ email: uniqueEmail('new') })
        expect(only.status).toBe(422)
        expect(only.body.details.fieldErrors).toEqual({ _form: 'Nothing to change.' })
        const mixed = await adminAgent.patch(`${USERS}/${target.id}`).send({ email: uniqueEmail('new'), fullName: 'Same Email' })
        expect(mixed.status).toBe(200)
        expect((await rowOf(target.id)).email).toBe(target.email)
    })

    it('validation and shape errors', async () => {
        const target = await createUser(pool)
        const send = (body) => adminAgent.patch(`${USERS}/${target.id}`).send(body)
        expect((await send({})).body.details.fieldErrors).toEqual({ _form: 'Nothing to change.' })
        expect((await send({ fullName: 'A' })).body.details.fieldErrors).toEqual({ fullName: 'Enter the full name.' })
        expect((await send({ role: 'boss' })).body.details.fieldErrors).toEqual({ role: 'Choose a role.' })
        expect((await send({ isActive: 'false' })).body.details.fieldErrors).toEqual({ isActive: 'Choose yes or no.' })
        expect((await send({ permissions: 'all' })).status).toBe(422)
    })

    it('404 for an unknown or malformed id', async () => {
        for (const id of ['11111111-1111-4111-8111-111111111111', 'abc']) {
            expect((await adminAgent.patch(`${USERS}/${id}`).send({ fullName: 'Nobody Here' })).status).toBe(404)
        }
    })
})

describe('deactivating and reactivating', () => {
    it('signs the person out everywhere at once, keeps their history, and blocks sign-in', async () => {
        const target = await createUser(pool)
        const targetAgent = await signIn(target)
        await pool.query(`INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'test.history', '{}')`, [target.id])
        expect((await targetAgent.get(ME)).status).toBe(200)

        const res = await adminAgent.patch(`${USERS}/${target.id}`).send({ isActive: false })
        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({ changed: true, user: { id: target.id, isActive: false } })
        expect((await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [target.id])).rowCount).toBe(0)
        expect((await targetAgent.get(ME)).status).toBe(401)
        const login = await browser().post(LOGIN).send({ email: target.email, password: target.password })
        expect(login.status).toBe(401)
        expect(login.body.code).toBe('invalid_credentials')

        expect((await audits('user.deactivated', target.id))).toHaveLength(1)
        expect((await pool.query(`SELECT 1 FROM audit_logs WHERE user_id = $1 AND action = 'test.history'`, [target.id])).rowCount).toBe(1) // history kept
        expect((await rowOf(target.id)).email).toBe(target.email) // identity kept
    })

    it('reactivating lets them sign in again, with a fresh session', async () => {
        const target = await createUser(pool)
        await adminAgent.patch(`${USERS}/${target.id}`).send({ isActive: false })
        const res = await adminAgent.patch(`${USERS}/${target.id}`).send({ isActive: true })
        expect(res.body).toMatchObject({ changed: true, user: { isActive: true } })
        expect((await audits('user.activated', target.id))).toHaveLength(1)
        const again = await signIn(target)
        expect((await again.get(ME)).status).toBe(200)
    })

    it('deactivating an already deactivated account changes nothing', async () => {
        const target = await createUser(pool, { isActive: false })
        const res = await adminAgent.patch(`${USERS}/${target.id}`).send({ isActive: false })
        expect(res.body.changed).toBe(false)
    })
})

describe('the last administrator', () => {
    it('refuses to deactivate or demote the only active administrator (409), and changes nothing', async () => {
        await onlyTheseAdministrators(admin.id)
        const deactivate = await adminAgent.patch(`${USERS}/${admin.id}`).send({ isActive: false })
        expect(deactivate.status).toBe(409)
        expect(deactivate.body).toMatchObject({ code: 'last_administrator', details: { action: 'deactivate' } })
        expect(deactivate.body.message).toMatch(/last active administrator/)

        const demote = await adminAgent.patch(`${USERS}/${admin.id}`).send({ role: 'staff', permissions: [] })
        expect(demote.status).toBe(409)
        expect(demote.body.details).toEqual({ action: 'change_role' })

        const both = await adminAgent.patch(`${USERS}/${admin.id}`).send({ role: 'staff', permissions: [], isActive: false })
        expect(both.body.details).toEqual({ action: 'deactivate' })

        const row = await rowOf(admin.id)
        expect(row).toMatchObject({ role: 'administrator', is_active: true })
        expect((await adminAgent.get(ME)).status).toBe(200)
    })

    it('renaming or editing permissions of the only administrator is fine', async () => {
        await onlyTheseAdministrators(admin.id)
        const res = await adminAgent.patch(`${USERS}/${admin.id}`).send({ fullName: 'The Only Admin', permissions: ['audit_logs.view'] })
        expect(res.status).toBe(200)
        await pool.query(`UPDATE users SET full_name = 'Test User' WHERE id = $1`, [admin.id])
    })

    it('with two administrators one may be deactivated; then the remaining one is protected', async () => {
        const other = await createUser(pool, { role: 'administrator' })
        await onlyTheseAdministrators(admin.id, other.id)
        expect((await adminAgent.patch(`${USERS}/${other.id}`).send({ isActive: false })).status).toBe(200)
        const last = await adminAgent.patch(`${USERS}/${admin.id}`).send({ isActive: false })
        expect(last.status).toBe(409)
    })

    it('a deactivated administrator does not count', async () => {
        const b = await createUser(pool, { role: 'administrator' })
        const c = await createUser(pool, { role: 'administrator' })
        await onlyTheseAdministrators(admin.id, b.id, c.id)
        expect((await adminAgent.patch(`${USERS}/${b.id}`).send({ isActive: false })).status).toBe(200)
        expect((await adminAgent.patch(`${USERS}/${c.id}`).send({ isActive: false })).status).toBe(200) // admin remains
        expect((await adminAgent.patch(`${USERS}/${admin.id}`).send({ isActive: false })).status).toBe(409)
    })

    it('an administrator may deactivate or demote THEMSELVES when another active administrator exists', async () => {
        const other = await createUser(pool, { role: 'administrator' })
        await onlyTheseAdministrators(admin.id, other.id)
        const demote = await adminAgent.patch(`${USERS}/${admin.id}`).send({ role: 'staff', permissions: [] })
        expect(demote.status).toBe(200)
        expect((await rowOf(admin.id)).role).toBe('staff')
        await pool.query(`UPDATE users SET role = 'administrator' WHERE id = $1`, [admin.id])

        const selfOff = await adminAgent.patch(`${USERS}/${admin.id}`).send({ isActive: false })
        expect(selfOff.status).toBe(200)
        expect((await adminAgent.get(ME)).status).toBe(401) // they are signed out
    })

    it('a change that waits on a concurrent one is judged AFTER it (the administrator rows are locked)', async () => {
      // X and Y are the only active administrators. X asks to deactivate Y. While that request is waiting, a
      // concurrent change deactivates X. Y is then the last administrator and must NOT be deactivated.
        const x = await createUser(pool, { role: 'administrator' })
        const y = await createUser(pool, { role: 'administrator' })
        const xAgent = await signIn(x)
        await onlyTheseAdministrators(x.id, y.id)

        const other = await pool.connect()
        try {
            await other.query('BEGIN')
            await other.query(`SELECT id FROM users WHERE role = 'administrator' AND is_active ORDER BY id FOR UPDATE`) // "mid-change"

            let finished = false
            const pending = xAgent.patch(`${USERS}/${y.id}`).send({ isActive: false }).then((res) => {
            finished = true
            return res
            })
            await new Promise((resolve) => setTimeout(resolve, 400))
            expect(finished).toBe(false) // waiting for the other change, not racing past it

            await other.query('UPDATE users SET is_active = false WHERE id = $1', [x.id]) // the concurrent change
            await other.query('COMMIT')

            const res = await pending
            expect(res.status).toBe(409)
            expect(res.body.code).toBe('last_administrator')
            expect((await rowOf(y.id)).is_active).toBe(true) // the office still has an administrator
        } finally {
            other.release()
        }
    })

    it('two administrators deactivating each other at the same moment never leave nobody', async () => {
        const x = await createUser(pool, { role: 'administrator' })
        const y = await createUser(pool, { role: 'administrator' })
        const [xAgent, yAgent] = [await signIn(x), await signIn(y)]
        await onlyTheseAdministrators(x.id, y.id)
        const results = await Promise.all([
            xAgent.patch(`${USERS}/${y.id}`).send({ isActive: false }),
            yAgent.patch(`${USERS}/${x.id}`).send({ isActive: false }),
        ])
        const statuses = results.map((res) => res.status).sort()
        expect(statuses.filter((status) => status === 200)).toHaveLength(1) // exactly one succeeded
        expect([409, 401]).toContain(statuses.find((status) => status !== 200)) // the other was refused or already signed out
        const active = await pool.query('SELECT count(*) FROM users WHERE id = ANY($1::uuid[]) AND is_active', [[x.id, y.id]])
        expect(Number(active.rows[0].count)).toBe(1)
        })
    })
})
