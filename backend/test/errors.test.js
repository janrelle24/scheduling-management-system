import express from 'express'
import pinoHttp from 'pino-http'
import request from 'supertest'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { errorHandler } from '../src/middleware/errorHandler.js'
import { ApiError } from '../src/utils/ApiError.js'
import { createTestPool, silentLogger, UNREACHABLE_URL } from './helpers.js'

// These tests never touch the database (the pool is created but nothing queries it).
const pool = createTestPool(UNREACHABLE_URL)
const app = createApp({ pool, logger: silentLogger })
afterAll(() => pool.end())

describe('error handling', () => {
    it('unknown route -> 404 not_found in the standard shape', async () => {
        const res = await request(app).get('/api/v1/nope')
        expect(res.status).toBe(404)
        expect(res.body).toEqual({
        status: 404,
        code: 'not_found',
        message: 'The requested resource was not found.',
        details: null,
        })
    })

    it('malformed JSON -> 400 invalid_json', async () => {
        const res = await request(app).post('/api/v1/health').set('Content-Type', 'application/json').send('{"broken":')
        expect(res.status).toBe(400)
        expect(res.body.code).toBe('invalid_json')
    })

    it('oversized body -> 413 payload_too_large', async () => {
        const res = await request(app)
        .post('/api/v1/health')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ big: 'x'.repeat(200 * 1024) }))
        expect(res.status).toBe(413)
        expect(res.body.code).toBe('payload_too_large')
    })

    it('does not advertise Express', async () => {
        const res = await request(app).get('/api/v1/nope')
        expect(res.headers['x-powered-by']).toBeUndefined()
    })
})

describe('errorHandler', () => {
    const testApp = express()
    testApp.use(pinoHttp({ logger: silentLogger }))
    testApp.get('/boom', () => {
        throw new Error('SELECT * FROM secret_table failed at /srv/app/db.js')
    })
    testApp.get('/conflict', () => {
        throw new ApiError(409, 'slot_unavailable', 'Slot taken.', { reason: 'conflict' })
    })
    testApp.get('/db-down', () => {
        throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' })
    })
    testApp.use(errorHandler)

    it('unexpected error -> generic 500 with no internal details', async () => {
        const res = await request(testApp).get('/boom')
        expect(res.status).toBe(500)
        expect(res.body).toEqual({ status: 500, code: 'server_error', message: 'Something went wrong.', details: null })
        expect(JSON.stringify(res.body)).not.toContain('secret_table')
    })

    it('ApiError keeps its status, code and details', async () => {
        const res = await request(testApp).get('/conflict')
        expect(res.status).toBe(409)
        expect(res.body).toEqual({ status: 409, code: 'slot_unavailable', message: 'Slot taken.', details: { reason: 'conflict' } })
    })

    it('database connection error -> 503 without the address', async () => {
        const res = await request(testApp).get('/db-down')
        expect(res.status).toBe(503)
        expect(res.body.code).toBe('service_unavailable')
        expect(JSON.stringify(res.body)).not.toContain('10.0.0.5')
    })
})
