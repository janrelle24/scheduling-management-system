import { spawnSync } from 'node:child_process'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createAdministrator, DEFAULT_ADMIN_PERMISSIONS } from '../src/services/bootstrap.service.js'
import { createTestPool, ensureSchema, silentLogger, TEST_DATABASE_URL } from './helpers.js'

const suite = TEST_DATABASE_URL ? describe : describe.skip

suite('first administrator (needs TEST_DATABASE_URL)', () => {
    const pool = createTestPool()
    let n = 0
    const uniqueEmail = () => `admin${(n += 1)}-${Math.random().toString(36).slice(2, 7)}@example.com`

    beforeAll(() => ensureSchema(pool))
    afterAll(() => pool.end())

    it('creates an administrator with a hashed password, default permissions and an audit entry', async () => {
        const email = uniqueEmail()
        const password = 'a-long-secret-passphrase'
        const created = await createAdministrator(pool, { fullName: '  Elena Cruz ', email: email.toUpperCase(), password })
        expect(created.email).toBe(email) // stored in lowercase

        const user = (await pool.query('SELECT * FROM users WHERE id = $1', [created.id])).rows[0]
        expect(user.role).toBe('administrator')
        expect(user.is_active).toBe(true)
        expect(user.full_name).toBe('Elena Cruz')
        expect(user.password_hash).toMatch(/^\$argon2id\$/)
        expect(user.password_hash).not.toContain(password)

        const perms = (await pool.query('SELECT permission FROM user_permissions WHERE user_id = $1', [created.id])).rows
        expect(perms.map((row) => row.permission).sort()).toEqual([...DEFAULT_ADMIN_PERMISSIONS].sort())

        const audit = (await pool.query(`SELECT user_id, details::text AS details FROM audit_logs WHERE action = 'user.created' AND entity_id = $1`, [created.id])).rows
        expect(audit).toHaveLength(1)
        expect(audit[0].user_id).toBeNull()
        expect(audit[0].details).not.toContain(password)
    })

    it('the new administrator can sign in through the API', async () => {
        const email = uniqueEmail()
        await createAdministrator(pool, { fullName: 'Sign In Admin', email, password: 'a-long-secret-passphrase' })
        const res = await request(createApp({ pool, logger: silentLogger }))
        .post('/api/v1/auth/login')
        .set('X-Requested-With', 'vmasms')
        .send({ email, password: 'a-long-secret-passphrase' })
        expect(res.status).toBe(200)
        expect(res.body.user.role).toBe('administrator')
        expect(res.body.user.permissions).toContain('users.manage')
    })

    it('rejects a duplicate email regardless of case with 409', async () => {
        const email = uniqueEmail()
        await createAdministrator(pool, { fullName: 'First One', email, password: 'a-long-secret-passphrase' })
        await expect(
        createAdministrator(pool, { fullName: 'Second One', email: email.toUpperCase(), password: 'another-long-passphrase' }),
        ).rejects.toMatchObject({ status: 409, code: 'duplicate_email' })
    })

    it('rejects weak or malformed input with field errors, and creates nothing', async () => {
        const email = uniqueEmail()
        await expect(createAdministrator(pool, { fullName: 'X', email: 'nope', password: 'short' })).rejects.toMatchObject({
        status: 422,
        details: { fieldErrors: { fullName: expect.any(String), email: expect.any(String), password: expect.any(String) } },
        })
        await expect(createAdministrator(pool, { fullName: 'Valid Name', email, password: 'x'.repeat(129) })).rejects.toMatchObject({ status: 422 })
        expect((await pool.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount).toBe(0)
    })

    describe('npm run create-admin (the real script, piped input)', () => {
        const run = (input) =>
        spawnSync(process.execPath, ['scripts/create-admin.js'], {
            input,
            encoding: 'utf8',
            env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'test' },
        })

        it('creates the account and never echoes the password', () => {
        const email = uniqueEmail()
        const result = run(`Script Admin\n${email}\nscript-passphrase-123\nscript-passphrase-123\n`)
        expect(result.status).toBe(0)
        expect(result.stdout).toContain(`Created administrator Script Admin <${email}>`)
        expect(result.stdout + result.stderr).not.toContain('script-passphrase-123')
        })

        it('fails when the two passwords differ', async () => {
        const email = uniqueEmail()
        const result = run(`Script Admin\n${email}\nscript-passphrase-123\nsomething-else-entirely\n`)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('do not match')
        expect((await pool.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount).toBe(0)
        })
    })
})
