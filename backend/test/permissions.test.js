import cookieParser from 'cookie-parser'
import express from 'express'
import pinoHttp from 'pino-http'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { errorHandler } from '../src/middleware/errorHandler.js'
import { requireAuth } from '../src/middleware/requireAuth.js'
import { requirePermission } from '../src/middleware/requirePermission.js'
import { createSession } from '../src/repositories/sessions.repository.js'
import { allowedPermissions, effectivePermissions, hasAnyPermission, normalizePermissions, PERMISSIONS } from '../src/utils/permissions.js'
import { generateSessionToken, hashToken } from '../src/utils/tokens.js'
import { createTestPool, createUser, ensureSchema, silentLogger, TEST_DATABASE_URL } from './helpers.js'

describe('permission rules (no database)', () => {
    it('knows the 14 permission keys', () => {
        expect(PERMISSIONS).toHaveLength(14)
        expect(new Set(PERMISSIONS).size).toBe(14)
    })

    it('gives administrators users.manage and settings.manage automatically, sorted and de-duplicated', () => {
        expect(effectivePermissions('administrator', [])).toEqual(['settings.manage', 'users.manage'])
        expect(effectivePermissions('administrator', ['users.manage', 'reports.view'])).toEqual([
        'reports.view',
        'settings.manage',
        'users.manage',
        ])
    })

    it('does not add anything for staff', () => {
        expect(effectivePermissions('staff', ['reports.view'])).toEqual(['reports.view'])
        expect(effectivePermissions('staff', [])).toEqual([])
    })

    it('staff may hold the ten request/appointment/report permissions; only administrators may hold the audit and email ones', () => {
        expect(allowedPermissions('staff')).toHaveLength(10)
        expect(allowedPermissions('staff')).not.toContain('users.manage')
        expect(allowedPermissions('staff')).not.toContain('audit_logs.view')
        expect(allowedPermissions('administrator')).toEqual(expect.arrayContaining(['audit_logs.view', 'email_notifications.view', 'users.manage', 'settings.manage']))
        expect(allowedPermissions('administrator')).toHaveLength(14)
        // every allowed key is a real permission key
        for (const key of allowedPermissions('administrator')) expect(PERMISSIONS).toContain(key)
    })

    it('normalizePermissions: sorts, de-duplicates, adds the administrator fixed ones, and reports what the role may not hold', () => {
        expect(normalizePermissions('staff', ['reports.view', 'requests.view', 'reports.view'])).toEqual({
            permissions: ['reports.view', 'requests.view'],
            invalid: [],
        })
        expect(normalizePermissions('administrator', ['audit_logs.view'])).toEqual({
            permissions: ['audit_logs.view', 'settings.manage', 'users.manage'],
            invalid: [],
        })
        expect(normalizePermissions('staff', ['users.manage', 'audit_logs.view', 'nonsense', 'nonsense', 'requests.view'])).toEqual({
            permissions: ['requests.view'],
            invalid: ['users.manage', 'audit_logs.view', 'nonsense'],
        })
        expect(normalizePermissions('administrator', ['bogus']).invalid).toEqual(['bogus'])
    })

    it('hasAnyPermission: any one is enough; empty list means any signed-in user; no user means no', () => {
        const user = { permissions: ['requests.view'] }
        expect(hasAnyPermission(user, ['requests.view', 'reports.view'])).toBe(true)
        expect(hasAnyPermission(user, ['reports.view'])).toBe(false)
        expect(hasAnyPermission(user, [])).toBe(true)
        expect(hasAnyPermission(user, undefined)).toBe(true)
        expect(hasAnyPermission(null, [])).toBe(false)
    })
})

const suite = TEST_DATABASE_URL ? describe : describe.skip

suite('requireAuth + requirePermission (needs TEST_DATABASE_URL)', () => {
    const pool = createTestPool()
    const app = express()
    app.locals.pool = pool
    app.locals.config = { sessionIdleMinutes: 30, sessionMaxHours: 12 }
    app.use(pinoHttp({ logger: silentLogger }))
    app.use(cookieParser())
    const ok = (req, res) => res.json({ ok: true })
    app.get('/reports', requireAuth, requirePermission('reports.view'), ok)
    app.get('/either', requireAuth, requirePermission('reports.view', 'requests.view'), ok)
    app.get('/users', requireAuth, requirePermission('users.manage'), ok)
    app.get('/any-signed-in', requireAuth, requirePermission(), ok)
    app.use(errorHandler)

    async function cookieFor(user) {
        const token = generateSessionToken()
        await createSession(pool, { userId: user.id, tokenHash: hashToken(token), maxHours: 12 })
        return `vmasms_session=${token}`
    }

    beforeAll(() => ensureSchema(pool))
    afterAll(() => pool.end())

    it('401 when not signed in (not 403)', async () => {
        const res = await request(app).get('/reports')
        expect(res.status).toBe(401)
    })

    it('403 without the permission, and the denial is audited without the query string', async () => {
        const user = await createUser(pool)
        const res = await request(app).get('/reports?patient=secret').set('Cookie', await cookieFor(user))
        expect(res.status).toBe(403)
        expect(res.body).toEqual({ status: 403, code: 'forbidden', message: "You don't have permission to do that.", details: null })

        const { rows } = await pool.query(
        `SELECT entity_type, details FROM audit_logs WHERE action = 'security.access_denied' AND user_id = $1`,
        [user.id],
        )
        expect(rows).toHaveLength(1)
        expect(rows[0].details).toEqual({ method: 'GET', path: '/reports', required: ['reports.view'] })
    })

    it('200 with the permission', async () => {
        const user = await createUser(pool, { permissions: ['reports.view'] })
        const res = await request(app).get('/reports').set('Cookie', await cookieFor(user))
        expect(res.status).toBe(200)
    })

    it('accepts any one of several permissions', async () => {
        const user = await createUser(pool, { permissions: ['requests.view'] })
        const res = await request(app).get('/either').set('Cookie', await cookieFor(user))
        expect(res.status).toBe(200)
    })

    it('administrators pass users.manage with nothing stored; staff do not', async () => {
        const admin = await createUser(pool, { role: 'administrator' })
        const staff = await createUser(pool)
        expect((await request(app).get('/users').set('Cookie', await cookieFor(admin))).status).toBe(200)
        expect((await request(app).get('/users').set('Cookie', await cookieFor(staff))).status).toBe(403)
    })

    it('with no keys, any signed-in user passes', async () => {
        const user = await createUser(pool)
        expect((await request(app).get('/any-signed-in').set('Cookie', await cookieFor(user))).status).toBe(200)
    })

    it('a permission removed from the database stops working on the next request', async () => {
        const user = await createUser(pool, { permissions: ['reports.view'] })
        const cookie = await cookieFor(user)
        expect((await request(app).get('/reports').set('Cookie', cookie)).status).toBe(200)
        await pool.query('DELETE FROM user_permissions WHERE user_id = $1', [user.id])
        expect((await request(app).get('/reports').set('Cookie', cookie)).status).toBe(403)
    })
})
