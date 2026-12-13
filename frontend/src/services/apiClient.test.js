import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './ApiError'
import { apiRequest } from './apiClient'
import { onUnauthorized } from './mockSession'

// A fake server response: a status and a JSON (or raw text) body.
const respond = (status, body, { raw = false } = {}) =>
    new Response(body === undefined ? null : raw ? body : JSON.stringify(body), { status })

let fetchMock
beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
    vi.unstubAllGlobals()
    onUnauthorized(null) // clear any listener
})

const failure = async (promise) => {
    try {
        await promise
    } catch (error) {
        return error
    }
    return null
}

describe('apiRequest', () => {
    it('sends the cookie and the CSRF header, and JSON only when there is a body', async () => {
        fetchMock.mockImplementation(async () => respond(200, { ok: true }))
        await apiRequest('/auth/login', { method: 'POST', body: { email: 'a@b.co', password: 'x' } })
        const [url, init] = fetchMock.mock.calls[0]
        expect(url).toBe('/api/v1/auth/login')
        expect(init.method).toBe('POST')
        expect(init.credentials).toBe('include')
        expect(init.headers['X-Requested-With']).toBe('vmasms')
        expect(init.headers['Content-Type']).toBe('application/json')
        expect(JSON.parse(init.body)).toEqual({ email: 'a@b.co', password: 'x' })

        await apiRequest('/auth/me')
        const get = fetchMock.mock.calls[1][1]
        expect(get.method).toBe('GET')
        expect(get.headers['Content-Type']).toBeUndefined()
        expect(get.body).toBeUndefined()
    })

    it('sends extra headers such as If-Match, without losing the standard ones', async () => {
        fetchMock.mockImplementation(async () => respond(200, {}))
        await apiRequest('/admin/scheduling-settings', { method: 'PATCH', body: {}, headers: { 'If-Match': '"3"' } })
        const { headers } = fetchMock.mock.calls[0][1]
        expect(headers['If-Match']).toBe('"3"')
        expect(headers['X-Requested-With']).toBe('vmasms')
        expect(headers['Content-Type']).toBe('application/json')
    })

    it('returns the parsed JSON, or null for an empty body', async () => {
        fetchMock.mockResolvedValueOnce(respond(200, { user: { id: '1' } }))
        expect(await apiRequest('/auth/me')).toEqual({ user: { id: '1' } })
        fetchMock.mockResolvedValueOnce(respond(204))
        expect(await apiRequest('/something')).toBeNull()
    })

    it('turns an error response into the ApiError the screens expect', async () => {
        fetchMock.mockResolvedValue(
        respond(422, { status: 422, code: 'validation_failed', message: 'Fix it.', details: { fieldErrors: { email: 'Bad.' } } }),
        )
        const error = await failure(apiRequest('/x', { method: 'POST', body: {} }))
        expect(error).toBeInstanceOf(ApiError)
        expect(error).toMatchObject({ status: 422, code: 'validation_failed', message: 'Fix it.', details: { fieldErrors: { email: 'Bad.' } } })
    })

    it('gives a generic error when the server answers with something that is not JSON', async () => {
        fetchMock.mockResolvedValue(respond(502, '<html>Bad gateway</html>', { raw: true }))
        const error = await failure(apiRequest('/x'))
        expect(error).toMatchObject({ status: 502, code: 'server_error', message: 'Something went wrong.', details: null })
    })

    it('reports an unreachable server as status 0 / network_error', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
        const error = await failure(apiRequest('/x'))
        expect(error).toBeInstanceOf(ApiError)
        expect(error).toMatchObject({ status: 0, code: 'network_error' })
    })

    it('a 401 on a protected call signs the app out; on a public call it does not', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        fetchMock.mockImplementation(async () =>
        respond(401, { status: 401, code: 'unauthenticated', message: 'Please sign in again.', details: null }),
        )

        expect((await failure(apiRequest('/requests'))).status).toBe(401)
        expect(listener).toHaveBeenCalledTimes(1)

        expect((await failure(apiRequest('/auth/login', { method: 'POST', body: {}, public: true }))).status).toBe(401)
        expect(listener).toHaveBeenCalledTimes(1) // unchanged: a wrong password is not a timeout
    })

    it('other errors (403, 429, 500) never trigger the sign-out reaction', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        for (const status of [403, 429, 500]) {
        fetchMock.mockResolvedValueOnce(respond(status, { status, code: 'x', message: 'm', details: null }))
        await failure(apiRequest('/requests'))
        }
        expect(listener).not.toHaveBeenCalled()
    })

    it('never writes to browser storage', async () => {
        const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
        vi.stubGlobal('localStorage', storage)
        vi.stubGlobal('sessionStorage', storage)
        fetchMock.mockResolvedValue(respond(200, { user: {} }))
        await apiRequest('/auth/login', { method: 'POST', body: { email: 'a@b.co', password: 'x' }, public: true })
        expect(storage.setItem).not.toHaveBeenCalled()
    })
})
