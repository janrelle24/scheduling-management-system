import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUser, getUser, listUsers, setUserActive, updateUser } from './userService'
import { onUnauthorized } from './mockSession'

const respond = (status, body) => new Response(JSON.stringify(body), { status })
const account = { id: 'u-1', fullName: 'Ana Lopez', email: 'ana@example.com', role: 'staff', isActive: true, permissions: ['requests.view'] }
const apiError = (status, code, details = null) => ({ status, code, message: 'm', details })

let fetchMock
beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
    vi.unstubAllGlobals()
    onUnauthorized(null)
})
const failure = async (promise) => {
    try {
        await promise
    } catch (error) {
        return error
    }
    return null
}
const lastCall = () => {
    const [url, init] = fetchMock.mock.calls.at(-1)
    return { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers }
}

describe('real accounts service', () => {
    it('listUsers reads GET /users', async () => {
        fetchMock.mockImplementation(async () => respond(200, { items: [account], total: 1 }))
        expect(await listUsers()).toEqual({ items: [account], total: 1 })
        expect(lastCall()).toMatchObject({ url: '/api/v1/users', method: 'GET' })
    })

    it('getUser reads one account, and escapes the id', async () => {
        fetchMock.mockImplementation(async () => respond(200, account))
        await getUser('a/b?c')
        expect(lastCall().url).toBe('/api/v1/users/a%2Fb%3Fc')
    })

    it('createUser POSTs name, email, role and permissions and returns the account and the invitation state', async () => {
        fetchMock.mockImplementation(async () => respond(201, { user: account, invitation: 'queued' }))
        const result = await createUser({ fullName: 'Ana Lopez', email: 'ana@example.com', role: 'staff', permissions: ['requests.view'], ignored: 'x' })
        expect(result).toEqual({ user: account, invitation: 'queued' })
        const call = lastCall()
        expect(call).toMatchObject({ url: '/api/v1/users', method: 'POST' })
        expect(call.body).toEqual({ fullName: 'Ana Lopez', email: 'ana@example.com', role: 'staff', permissions: ['requests.view'] }) // exactly these, nothing extra
    })

    it('updateUser PATCHes name, role and permissions together', async () => {
        fetchMock.mockImplementation(async () => respond(200, { user: account, changed: true }))
        await updateUser('u-1', { fullName: 'Ana L.', role: 'staff', permissions: ['reports.view'] })
        expect(lastCall()).toMatchObject({
        url: '/api/v1/users/u-1',
        method: 'PATCH',
        body: { fullName: 'Ana L.', role: 'staff', permissions: ['reports.view'] },
        })
    })

    it('setUserActive PATCHes only isActive', async () => {
        fetchMock.mockImplementation(async () => respond(200, { user: { ...account, isActive: false }, changed: true }))
        await setUserActive('u-1', false)
        expect(lastCall()).toMatchObject({ url: '/api/v1/users/u-1', method: 'PATCH', body: { isActive: false } })
    })

    it('passes the structured errors the screens rely on straight through', async () => {
        const cases = [
        [409, 'duplicate_email', { fieldErrors: { email: 'An account with this email already exists.' } }],
        [409, 'last_administrator', { action: 'deactivate' }],
        [422, 'invalid_permission', { fieldErrors: { permissions: 'x' }, invalid: ['users.manage'] }],
        [422, 'validation_failed', { fieldErrors: { fullName: 'Enter the full name.' } }],
        ]
        for (const [status, code, details] of cases) {
        fetchMock.mockImplementationOnce(async () => respond(status, apiError(status, code, details)))
        expect(await failure(updateUser('u-1', { fullName: 'x', role: 'staff', permissions: [] }))).toMatchObject({ status, code, details })
        }
    })

    it('403 is not a sign-out; 401 is', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        fetchMock.mockImplementationOnce(async () => respond(403, apiError(403, 'forbidden')))
        await failure(listUsers())
        expect(listener).not.toHaveBeenCalled()
        fetchMock.mockImplementationOnce(async () => respond(401, apiError(401, 'unauthenticated')))
        await failure(listUsers())
        expect(listener).toHaveBeenCalledTimes(1)
    })
})
