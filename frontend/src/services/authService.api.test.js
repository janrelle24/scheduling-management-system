import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkResetToken, forgotPassword, getCurrentUser, login, logout, resetPassword } from './authService'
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

describe('real account recovery service', () => {
    const lastRequest = () => {
        const [url, init] = fetchMock.mock.calls.at(-1)
        return { url, method: init.method, body: JSON.parse(init.body) }
    }

    it('forgotPassword POSTs the email (body, public) and returns { ok }', async () => {
        fetchMock.mockImplementation(async () => respond(200, { ok: true }))
        expect(await forgotPassword({ email: 'ana@example.com' })).toEqual({ ok: true })
        expect(lastRequest()).toEqual({ url: '/api/v1/auth/forgot-password', method: 'POST', body: { email: 'ana@example.com' } })
    })

    it('checkResetToken sends the token in the BODY, never in the URL', async () => {
        fetchMock.mockImplementation(async () => respond(200, { valid: true }))
        expect(await checkResetToken({ token: 'secret-link-token' })).toEqual({ valid: true })
        const request = lastRequest()
        expect(request).toEqual({ url: '/api/v1/auth/check-reset-token', method: 'POST', body: { token: 'secret-link-token' } })
        expect(request.url).not.toContain('secret-link-token')
    })

    it('resetPassword POSTs token and new password', async () => {
        fetchMock.mockImplementation(async () => respond(200, { ok: true }))
        await resetPassword({ token: 't', newPassword: 'a-long-new-passphrase' })
        expect(lastRequest()).toEqual({ url: '/api/v1/auth/reset-password', method: 'POST', body: { token: 't', newPassword: 'a-long-new-passphrase' } })
    })

    it('these are public calls: even a 401 from them is not a "your session ended" sign-out', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        const calls = [
            () => forgotPassword({ email: 'a@b.co' }),
            () => checkResetToken({ token: 't' }),
            () => resetPassword({ token: 't', newPassword: 'a-long-new-passphrase' }),
        ]
        for (const call of calls) {
            fetchMock.mockImplementationOnce(async () => respond(401, { status: 401, code: 'unauthenticated', message: 'm', details: null }))
            expect(await failure(call())).toMatchObject({ status: 401 })
        }
        expect(listener).not.toHaveBeenCalled()
    })

    it('errors reach the screens, and a bad link or rate limit is never mistaken for a session timeout', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        const cases = [
            [400, 'invalid_token'],
            [422, 'validation_failed'],
            [429, 'too_many_requests'],
        ]
        for (const [status, code] of cases) {
            fetchMock.mockImplementationOnce(async () => respond(status, { status, code, message: 'm', details: null }))
            expect(await failure(resetPassword({ token: 't', newPassword: 'x' }))).toMatchObject({ status, code })
        }
        fetchMock.mockImplementationOnce(async () => respond(429, { status: 429, code: 'too_many_requests', message: 'm', details: null }))
        expect(await failure(forgotPassword({ email: 'a@b.co' }))).toMatchObject({ status: 429 })
        expect(listener).not.toHaveBeenCalled()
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
