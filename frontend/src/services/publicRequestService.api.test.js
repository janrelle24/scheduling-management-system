import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onUnauthorized } from './mockSession'
import { submitRequest } from './publicRequestService'

const respond = (status, body) => new Response(JSON.stringify(body), { status })
const form = { fullName: 'Maria Santos', email: 'maria@example.com', phone: '', purpose: 'Courtesy call', date: '2026-12-22', startTime: '10:00' }
const confirmation = {
    referenceNumber: 'REQ-2026-K7M4Q9',
    status: 'pending',
    preferredStartAt: '2026-12-22T10:00:00+08:00',
    preferredEndAt: '2026-12-22T11:00:00+08:00',
    requesterEmail: 'maria@example.com',
    acknowledgement: 'queued',
    timeMayBeUnavailable: false,
}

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

describe('real public request service', () => {
    it('POSTs exactly the six form fields to the public endpoint and returns the confirmation untouched', async () => {
        fetchMock.mockImplementation(async () => respond(201, confirmation))
        const result = await submitRequest({ ...form, somethingElse: 'must not be sent', isAdmin: true })
        expect(result).toEqual(confirmation)

        const [url, init] = fetchMock.mock.calls[0]
        expect(url).toBe('/api/v1/public/appointment-requests')
        expect(init.method).toBe('POST')
        expect(JSON.parse(init.body)).toEqual(form)
        expect(init.credentials).toBe('include')
        expect(init.headers['X-Requested-With']).toBe('vmasms') // the server's CSRF check
    })

    it('passes the errors the form already knows how to show', async () => {
        const fieldErrors = { date: 'The office is closed on that day. Please choose a working day.' }
        const cases = [
        [422, 'validation_failed', { fieldErrors }],
        [409, 'duplicate_submission', null],
        [429, 'too_many_requests', null],
        [500, 'server_error', null],
        ]
        for (const [status, code, details] of cases) {
        fetchMock.mockImplementationOnce(async () => respond(status, { status, code, message: 'm', details }))
        expect(await failure(submitRequest(form))).toMatchObject({ status, code, details })
        }
    })

    it('an unreachable server is status 0 (the form shows its "try again" message)', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
        expect(await failure(submitRequest(form))).toMatchObject({ status: 0, code: 'network_error' })
    })

    it('is a public call: nothing it returns can sign anybody out', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        fetchMock.mockImplementationOnce(async () => respond(401, { status: 401, code: 'unauthenticated', message: 'm', details: null }))
        await failure(submitRequest(form))
        expect(listener).not.toHaveBeenCalled()
    })
})
