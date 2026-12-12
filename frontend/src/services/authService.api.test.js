import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentUser, login, logout } from './authService'
import { onUnauthorized, requireActor, setMockActor } from './mockSession'

const respond = (status, body) => new Response(JSON.stringify(body), { status })
const user = { id: 'u-1', fullName: 'Elena Cruz', email: 'elena@office.gov.ph', role: 'administrator', permissions: ['users.manage'] }

let fetchMock
beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
    vi.unstubAllGlobals()
    onUnauthorized(null)
    setMockActor(null)
})

const failure = async (promise) => {
    try {
        await promise
    } catch (error) {
        return error
    }
    return null
}

describe('real sign-in service', () => {
    it('login posts the email and password and returns the account', async () => {
        fetchMock.mockResolvedValue(respond(200, { user }))
        const result = await login({ email: 'elena@office.gov.ph', password: 'secret-passphrase' })
        expect(result).toEqual({ user })
        const [url, init] = fetchMock.mock.calls[0]
        expect(url).toBe('/api/v1/auth/login')
        expect(init.method).toBe('POST')
        expect(JSON.parse(init.body)).toEqual({ email: 'elena@office.gov.ph', password: 'secret-passphrase' })
    })

    it('login surfaces 401, 422 and 429 for the sign-in screen, without triggering the timeout reaction', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        const cases = [
        [401, 'invalid_credentials'],
        [422, 'validation_failed'],
        [429, 'too_many_requests'],
        ]
        for (const [status, code] of cases) {
        fetchMock.mockResolvedValueOnce(respond(status, { status, code, message: 'm', details: null }))
        expect(await failure(login({ email: 'a@b.co', password: 'x' }))).toMatchObject({ status, code })
        }
        expect(listener).not.toHaveBeenCalled()
    })

    it('logout posts to /auth/logout', async () => {
        fetchMock.mockResolvedValue(respond(200, { ok: true }))
        expect(await logout()).toEqual({ ok: true })
        expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/auth/logout')
        expect(fetchMock.mock.calls[0][1].method).toBe('POST')
    })

    it('getCurrentUser reads /auth/me, and a 401 there only means "not signed in"', async () => {
        fetchMock.mockResolvedValueOnce(respond(200, { user }))
        expect(await getCurrentUser()).toEqual({ user })
        expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/auth/me')

        const listener = vi.fn()
        onUnauthorized(listener)
        fetchMock.mockResolvedValueOnce(respond(401, { status: 401, code: 'unauthenticated', message: 'Please sign in again.', details: null }))
        expect(await failure(getCurrentUser())).toMatchObject({ status: 401 })
        expect(listener).not.toHaveBeenCalled() // no "session timed out" screen on first load
    })
    })

    describe('mock services with a real (server) account', () => {
    it('trusts the permissions the server reported, even though the account is not in the mock data', () => {
        setMockActor({ ...user, permissions: ['requests.view'] }, { fromServer: true })
        expect(requireActor('requests.view').id).toBe('u-1')
        expect(() => requireActor('reports.view')).toThrow(expect.objectContaining({ status: 403 }))
    })

    it('still rejects an unknown account that did NOT come from the server (old mock behaviour)', () => {
        setMockActor({ ...user }, { fromServer: false })
        expect(() => requireActor()).toThrow(expect.objectContaining({ status: 401, code: 'session_ended' }))
    })

    it('has no actor after sign-out', () => {
        setMockActor({ ...user }, { fromServer: true })
        setMockActor(null)
        expect(() => requireActor()).toThrow(expect.objectContaining({ status: 401, code: 'unauthenticated' }))
    })
})
