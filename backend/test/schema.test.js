import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runMigrations } from '../src/db/migrate.js'
import { createTestPool, DEFAULT_SCHEDULING, TEST_DATABASE_URL } from './helpers.js'

// PostgreSQL error codes we expect
const EXCLUSION_VIOLATION = '23P01'
const CHECK_VIOLATION = '23514'
const UNIQUE_VIOLATION = '23505'
const RESTRICT_VIOLATION = '23001'

const suite = TEST_DATABASE_URL ? describe : describe.skip

suite('database schema (needs TEST_DATABASE_URL)', () => {
    const pool = createTestPool()
    let userId
    let counter = 0

    // 2030-01-DD at HH:MM Manila time, as an ISO string with offset.
    const at = (day, hour, minute = 0) =>
        `2030-01-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`

    async function insertRequest(overrides = {}) {
        counter += 1
        const values = {
        reference: `T-${counter}-${Math.random().toString(36).slice(2, 8)}`,
        source: 'online',
        encodedBy: null,
        ...overrides,
        }
        const { rows } = await pool.query(
        `INSERT INTO appointment_requests (reference_number, source, requester_name, purpose, preferred_start_at, encoded_by)
        VALUES ($1, $2, 'Test Person', 'Test purpose', $3, $4) RETURNING id`,
        [values.reference, values.source, at(1, 9), values.encodedBy],
        )
        return rows[0].id
    }

    async function insertAppointment(start, end, status = 'confirmed') {
        const requestId = await insertRequest()
        const { rows } = await pool.query(
        `INSERT INTO appointments (request_id, start_at, end_at, status, confirmed_by)
        VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [requestId, start, end, status, userId],
        )
        return rows[0].id
    }

    async function expectDbError(promise, code) {
        await expect(promise).rejects.toMatchObject({ code })
    }

    beforeAll(async () => {
        // SAFETY: this suite wipes the schema, so it only ever runs against a database named *_test.
        const { rows } = await pool.query('SELECT current_database() AS name')
        if (!rows[0].name.endsWith('_test')) {
        throw new Error(`Refusing to wipe "${rows[0].name}": test database names must end in _test`)
        }
        await pool.query('DROP SCHEMA public CASCADE')
        await pool.query('CREATE SCHEMA public')
        const applied = await runMigrations(pool)
        expect(applied).toEqual(['001_initial_schema.sql'])

        const user = await pool.query(
        `INSERT INTO users (full_name, email, role) VALUES ('Test Staff', 'staff@example.com', 'staff') RETURNING id`,
        )
        userId = user.rows[0].id
    })

    afterAll(() => pool.end())

    it('running migrations again changes nothing', async () => {
        expect(await runMigrations(pool)).toEqual([])
    })

    describe('appointments: overlap protection', () => {
        it('rejects an overlapping confirmed appointment (9-10 vs 9:30-10:30)', async () => {
        await insertAppointment(at(2, 9), at(2, 10))
        await expectDbError(insertAppointment(at(2, 9, 30), at(2, 10, 30)), EXCLUSION_VIOLATION)
        })

        it('allows adjacent appointments (9-10 then 10-10:30)', async () => {
        await insertAppointment(at(3, 9), at(3, 10))
        await expect(insertAppointment(at(3, 10), at(3, 10, 30))).resolves.toBeTruthy()
        })

        it('a cancelled appointment no longer blocks the time', async () => {
        const id = await insertAppointment(at(4, 9), at(4, 10))
        await pool.query(`UPDATE appointments SET status = 'cancelled' WHERE id = $1`, [id])
        await expect(insertAppointment(at(4, 9, 30), at(4, 10, 30))).resolves.toBeTruthy()
        })

        it('rescheduling into a conflict fails and keeps the original time', async () => {
        await insertAppointment(at(5, 13), at(5, 14))
        const id = await insertAppointment(at(5, 9), at(5, 10))
        await expectDbError(
            pool.query('UPDATE appointments SET start_at = $2, end_at = $3 WHERE id = $1', [id, at(5, 13, 30), at(5, 14, 30)]),
            EXCLUSION_VIOLATION,
        )
        const { rows } = await pool.query('SELECT start_at FROM appointments WHERE id = $1', [id])
        expect(rows[0].start_at.toISOString()).toBe(new Date(at(5, 9)).toISOString())
        })

        it('rescheduling within its own old slot is not a self-conflict', async () => {
        const id = await insertAppointment(at(6, 9), at(6, 10))
        await expect(
            pool.query('UPDATE appointments SET start_at = $2, end_at = $3 WHERE id = $1', [id, at(6, 9, 30), at(6, 10, 30)]),
        ).resolves.toBeTruthy()
        })

        it('two simultaneous bookings of overlapping times: exactly one wins', async () => {
        const [a, b] = await Promise.allSettled([
            insertAppointment(at(7, 9), at(7, 10)),
            insertAppointment(at(7, 9, 30), at(7, 10, 30)),
        ])
        const statuses = [a.status, b.status].sort()
        expect(statuses).toEqual(['fulfilled', 'rejected'])
        const loser = a.status === 'rejected' ? a : b
        expect(loser.reason.code).toBe(EXCLUSION_VIOLATION)
        })

        it('rejects end <= start', async () => {
        await expectDbError(insertAppointment(at(8, 10), at(8, 10)), CHECK_VIOLATION)
        await expectDbError(insertAppointment(at(8, 10), at(8, 9)), CHECK_VIOLATION)
        })

        it('allows only one appointment per request', async () => {
        const requestId = await insertRequest()
        const sql = `INSERT INTO appointments (request_id, start_at, end_at, confirmed_by) VALUES ($1, $2, $3, $4)`
        await pool.query(sql, [requestId, at(9, 9), at(9, 10), userId])
        await expectDbError(pool.query(sql, [requestId, at(9, 11), at(9, 12), userId]), UNIQUE_VIOLATION)
        })
    })

    describe('audit_logs: append-only', () => {
        let auditId
        beforeAll(async () => {
        const { rows } = await pool.query(
            `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'test.action', '{"result":"success"}') RETURNING id`,
            [userId],
        )
        auditId = rows[0].id
        })

        it('allows inserts', () => {
        expect(auditId).toBeTruthy()
        })
        it('blocks UPDATE', async () => {
        await expectDbError(pool.query(`UPDATE audit_logs SET action = 'x' WHERE id = $1`, [auditId]), RESTRICT_VIOLATION)
        })
        it('blocks DELETE', async () => {
        await expectDbError(pool.query('DELETE FROM audit_logs WHERE id = $1', [auditId]), RESTRICT_VIOLATION)
        })
        it('blocks TRUNCATE', async () => {
        await expectDbError(pool.query('TRUNCATE audit_logs'), RESTRICT_VIOLATION)
        })
    })

    describe('scheduling settings defaults', () => {
        it('creates the single placeholder row, and migrating again does not duplicate or overwrite it', async () => {
            const { rows } = await pool.query(`SELECT key, value, updated_by FROM system_settings`)
            expect(rows).toHaveLength(1)
            expect(rows[0].key).toBe('scheduling')
            expect(rows[0].value).toEqual(DEFAULT_SCHEDULING)
            expect(rows[0].updated_by).toBeNull()
        
            await pool.query(`UPDATE system_settings SET value = jsonb_set(value, '{bufferMinutes}', '30') WHERE key = 'scheduling'`)
            expect(await runMigrations(pool)).toEqual([]) // nothing to apply
            const after = (await pool.query(`SELECT value FROM system_settings WHERE key = 'scheduling'`)).rows[0]
            expect(after.value.bufferMinutes).toBe(30) // an administrator's change is never reset by a migration
            await pool.query(`UPDATE system_settings SET value = $1 WHERE key = 'scheduling'`, [JSON.stringify(DEFAULT_SCHEDULING)])
        })
    })

    describe('scheduling settings defaults', () => {
        it('creates the single placeholder row, and migrating again does not duplicate or overwrite it', async () => {
            const { rows } = await pool.query(`SELECT key, value, updated_by FROM system_settings`)
            expect(rows).toHaveLength(1)
            expect(rows[0].key).toBe('scheduling')
            expect(rows[0].value).toEqual(DEFAULT_SCHEDULING)
            expect(rows[0].updated_by).toBeNull()
        
            await pool.query(`UPDATE system_settings SET value = jsonb_set(value, '{bufferMinutes}', '30') WHERE key = 'scheduling'`)
            expect(await runMigrations(pool)).toEqual([]) // nothing to apply
            const after = (await pool.query(`SELECT value FROM system_settings WHERE key = 'scheduling'`)).rows[0]
            expect(after.value.bufferMinutes).toBe(30) // an administrator's change is never reset by a migration
            await pool.query(`UPDATE system_settings SET value = $1 WHERE key = 'scheduling'`, [JSON.stringify(DEFAULT_SCHEDULING)])
        })
    })

    describe('auth_tokens', () => {
        const insertToken = (hash, { user = userId, purpose = 'invitation', expires = "now() + interval '1 hour'" } = {}) =>
            pool.query(`INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1, $2, $3, ${expires})`, [user, purpose, hash.padEnd(64, '0')])
    
        it('stores a link, and refuses a duplicate token hash', async () => {
            await insertToken('bbb1')
            await expectDbError(insertToken('bbb1'), UNIQUE_VIOLATION)
        })
    
        it('only knows the two purposes', async () => {
            await insertToken('bbb2', { purpose: 'password_reset' })
            await expectDbError(insertToken('bbb3', { purpose: 'login' }), CHECK_VIOLATION)
        })
    
        it('refuses a link that expires before it was created', async () => {
            await expectDbError(insertToken('bbb4', { expires: "now() - interval '1 hour'" }), CHECK_VIOLATION)
        })
    
        it('a new link starts unused, and links are removed together with their user', async () => {
            const { rows } = await pool.query(`INSERT INTO users (full_name, email, role) VALUES ('Temp', 'temp-token@example.com', 'staff') RETURNING id`)
            await insertToken('bbb5', { user: rows[0].id })
            const row = (await pool.query('SELECT used_at FROM auth_tokens WHERE token_hash = $1', ['bbb5'.padEnd(64, '0')])).rows[0]
            expect(row.used_at).toBeNull()
            await pool.query('DELETE FROM users WHERE id = $1', [rows[0].id])
            expect((await pool.query('SELECT 1 FROM auth_tokens WHERE token_hash = $1', ['bbb5'.padEnd(64, '0')])).rowCount).toBe(0)
        })
    })

    describe('sessions', () => {
        const insertSession = (hash, { user = userId, expires = "now() + interval '1 hour'" } = {}) =>
        pool.query(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, ${expires})`, [user, hash.padEnd(64, '0')])
    
        it('stores a session and refuses a duplicate token hash', async () => {
            await insertSession('aaa1')
            await expectDbError(insertSession('aaa1'), UNIQUE_VIOLATION)
        })
    
        it('refuses a session that expires before it was created', async () => {
            await expectDbError(insertSession('aaa2', { expires: "now() - interval '1 hour'" }), CHECK_VIOLATION)
        })
    
        it('are removed together with their user', async () => {
            const { rows } = await pool.query(`INSERT INTO users (full_name, email, role) VALUES ('Temp', 'temp-session@example.com', 'staff') RETURNING id`)
            await insertSession('aaa3', { user: rows[0].id })
            await pool.query('DELETE FROM users WHERE id = $1', [rows[0].id])
            const left = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', ['aaa3'.padEnd(64, '0')])
            expect(left.rowCount).toBe(0)
        })
    })

    describe('other constraints', () => {
        it('treats emails as case-insensitive unique', async () => {
        await pool.query(`INSERT INTO users (full_name, email, role) VALUES ('A', 'Case@Example.com', 'staff')`)
        await expectDbError(
            pool.query(`INSERT INTO users (full_name, email, role) VALUES ('B', 'case@example.COM', 'staff')`),
            UNIQUE_VIOLATION,
        )
        })

        it('allows an invited user with no password yet', async () => {
        const { rows } = await pool.query(
            `INSERT INTO users (full_name, email, role) VALUES ('Invited', 'invited@example.com', 'staff') RETURNING password_hash`,
        )
        expect(rows[0].password_hash).toBeNull()
        })

        it('rejects an unknown role and an unknown permission', async () => {
        await expectDbError(
            pool.query(`INSERT INTO users (full_name, email, role) VALUES ('X', 'x@example.com', 'superuser')`),
            CHECK_VIOLATION,
        )
        await expectDbError(
            pool.query(`INSERT INTO user_permissions (user_id, permission) VALUES ($1, 'everything.do')`, [userId]),
            CHECK_VIOLATION,
        )
        })

        it('in-person requests need an encoder; online requests must not have one', async () => {
            await expectDbError(insertRequest({ source: 'in_person', encodedBy: null }), CHECK_VIOLATION)
            await expectDbError(insertRequest({ source: 'online', encodedBy: userId }), CHECK_VIOLATION)
            await expect(insertRequest({ source: 'in_person', encodedBy: userId })).resolves.toBeTruthy()
        })

        it('rejects a duplicate reference number', async () => {
            await insertRequest({ reference: 'DUP-1' })
            await expectDbError(insertRequest({ reference: 'DUP-1' }), UNIQUE_VIOLATION)
        })

        it('limits internal notes to 1,000 characters', async () => {
            const requestId = await insertRequest()
            await expectDbError(
                pool.query('UPDATE appointment_requests SET internal_notes = $2 WHERE id = $1', [requestId, 'x'.repeat(1001)]),
                CHECK_VIOLATION,
            )
        })

        it('status history needs a request or an appointment, and allows a null old status', async () => {
            await expectDbError(
                pool.query(`INSERT INTO appointment_status_history (new_status) VALUES ('pending')`),
                CHECK_VIOLATION,
            )
            const requestId = await insertRequest()
            await expect(
                pool.query(
                `INSERT INTO appointment_status_history (request_id, old_status, new_status) VALUES ($1, NULL, 'pending')`,
                [requestId],
                ),
            ).resolves.toBeTruthy()
        })

        it('rejects negative email attempt counts and unknown statuses', async () => {
            const sql = `INSERT INTO email_notifications (recipient_email, template_key, status, attempt_count) VALUES ('a@b.co', 'approval', $1, $2)`
            await expectDbError(pool.query(sql, ['queued', -1]), CHECK_VIOLATION)
            await expectDbError(pool.query(sql, ['maybe', 0]), CHECK_VIOLATION)
            await expect(pool.query(sql, ['queued', 0])).resolves.toBeTruthy()
        })

        it('updated_at moves forward automatically on update', async () => {
            const requestId = await insertRequest()
            const before = (await pool.query('SELECT updated_at FROM appointment_requests WHERE id = $1', [requestId])).rows[0]
            await new Promise((resolve) => setTimeout(resolve, 20))
            await pool.query(`UPDATE appointment_requests SET purpose = 'changed' WHERE id = $1`, [requestId])
            const after = (await pool.query('SELECT updated_at FROM appointment_requests WHERE id = $1', [requestId])).rows[0]
            expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime())
        })
    })
})
