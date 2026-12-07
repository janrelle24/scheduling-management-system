import request from 'supertest'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createTestPool, silentLogger, TEST_DATABASE_URL, UNREACHABLE_URL } from './helpers.js'

describe('GET /api/v1/health', () => {
    const goodPool = createTestPool()
    const badPool = createTestPool(UNREACHABLE_URL)
    afterAll(async () => {
        await goodPool.end()
        await badPool.end()
    })

    it.skipIf(!TEST_DATABASE_URL)('returns 200 when the database is reachable', async () => {
        const res = await request(createApp({ pool: goodPool, logger: silentLogger })).get('/api/v1/health')
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ status: 'ok', database: 'up' })
    })

    it('returns 503 in the standard error shape when the database is down, without leaking details', async () => {
        const res = await request(createApp({ pool: badPool, logger: silentLogger })).get('/api/v1/health')
        expect(res.status).toBe(503)
        expect(res.body).toEqual({
        status: 503,
        code: 'service_unavailable',
        message: 'The service is temporarily unavailable.',
        details: null,
        })
        const text = JSON.stringify(res.body)
        expect(text).not.toContain('SuperSecretPw')
        expect(text).not.toContain('127.0.0.1')
    })
})
