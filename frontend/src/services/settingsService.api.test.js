import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const respond = (status, body) => new Response(JSON.stringify(body), { status })
const settings = (version) => ({
    timezone: 'Asia/Manila',
    workingHours: [{ label: 'Mon–Fri', daysOfWeek: [1, 2, 3, 4, 5], start: '08:00', end: '17:00' }],
    defaultDurationMinutes: 60,
    bufferMinutes: 0,
    requireReasonOnRejectCancel: true,
    emailOnDecision: true,
    sendAcknowledgement: true,
    retentionMonths: 24,
    unavailable: [],
    policyStatus: 'placeholder',
    version,
})
const apiError = (status, code, details = null) => ({ status, code, message: 'm', details })

let fetchMock
let service // loaded fresh for every test, because the service remembers the version it last saw
let onUnauthorized // taken from the SAME fresh module graph, or the service would not hear it
beforeEach(async () => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.resetModules()
    ;({ onUnauthorized } = await import('./mockSession'))
    service = await import('./settingsService')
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

describe('real scheduling settings service', () => {
    it('getSchedulingSettings reads the admin endpoint and returns the settings as they are', async () => {
        fetchMock.mockImplementation(async () => respond(200, settings('3')))
        expect(await service.getSchedulingSettings()).toEqual(settings('3'))
        const [url, init] = fetchMock.mock.calls[0]
        expect(url).toBe('/api/v1/admin/scheduling-settings')
        expect(init.method).toBe('GET')
    })

    it('updateSchedulingSettings PATCHes the whole page and sends the version it read as If-Match', async () => {
        const draft = { defaultDurationMinutes: '45', bufferMinutes: '15' }
        fetchMock
        .mockImplementationOnce(async () => respond(200, settings('3')))
        .mockImplementationOnce(async () => respond(200, { settings: settings('4'), changed: true, affectedAppointments: [] }))

        await service.getSchedulingSettings()
        const result = await service.updateSchedulingSettings(draft)

        expect(result).toEqual({ settings: settings('4'), changed: true, affectedAppointments: [] })
        const [url, init] = fetchMock.mock.calls[1]
        expect(url).toBe('/api/v1/admin/scheduling-settings')
        expect(init.method).toBe('PATCH')
        expect(init.headers['If-Match']).toBe('"3"')
        expect(JSON.parse(init.body)).toEqual(draft)
    })

    it('remembers the new version after each save, so the next save is not stale', async () => {
        fetchMock
        .mockImplementationOnce(async () => respond(200, settings('3')))
        .mockImplementationOnce(async () => respond(200, { settings: settings('4'), changed: true, affectedAppointments: [] }))
        .mockImplementationOnce(async () => respond(200, { settings: settings('5'), changed: true, affectedAppointments: [] }))
        await service.getSchedulingSettings()
        await service.updateSchedulingSettings({})
        await service.updateSchedulingSettings({})
        expect(fetchMock.mock.calls[1][1].headers['If-Match']).toBe('"3"')
        expect(fetchMock.mock.calls[2][1].headers['If-Match']).toBe('"4"')
    })

    it('sends no If-Match before the settings were ever loaded (the server then answers 400)', async () => {
        fetchMock.mockImplementation(async () => respond(400, apiError(400, 'version_required')))
        const error = await failure(service.updateSchedulingSettings({}))
        expect(fetchMock.mock.calls[0][1].headers['If-Match']).toBeUndefined()
        expect(error).toMatchObject({ status: 400, code: 'version_required' })
    })

    it('a 409 reaches the page as an ApiError, and the stale version is NOT replaced (reload is required)', async () => {
        fetchMock
        .mockImplementationOnce(async () => respond(200, settings('3')))
        .mockImplementationOnce(async () => respond(409, apiError(409, 'settings_changed')))
        .mockImplementationOnce(async () => respond(409, apiError(409, 'settings_changed')))
        await service.getSchedulingSettings()
        expect(await failure(service.updateSchedulingSettings({}))).toMatchObject({ status: 409, code: 'settings_changed' })
        await failure(service.updateSchedulingSettings({}))
        expect(fetchMock.mock.calls[2][1].headers['If-Match']).toBe('"3"') // it does not silently retry with a newer version
    })

    it('reading again (the reload) picks up the newer version', async () => {
        fetchMock
        .mockImplementationOnce(async () => respond(200, settings('3')))
        .mockImplementationOnce(async () => respond(200, settings('6')))
        .mockImplementationOnce(async () => respond(200, { settings: settings('7'), changed: true, affectedAppointments: [] }))
        await service.getSchedulingSettings()
        await service.getSchedulingSettings()
        await service.updateSchedulingSettings({})
        expect(fetchMock.mock.calls[2][1].headers['If-Match']).toBe('"6"')
    })

    it('a 422 carries the field errors to the form', async () => {
        const fieldErrors = { 'workingHours.0.end': 'The end time must be after the start time.' }
        fetchMock
        .mockImplementationOnce(async () => respond(200, settings('3')))
        .mockImplementationOnce(async () => respond(422, apiError(422, 'validation_failed', { fieldErrors })))
        await service.getSchedulingSettings()
        expect(await failure(service.updateSchedulingSettings({}))).toMatchObject({ status: 422, details: { fieldErrors } })
    })

    it('403 does not sign the person out; a 401 does', async () => {
        const listener = vi.fn()
        onUnauthorized(listener)
        fetchMock.mockImplementationOnce(async () => respond(403, apiError(403, 'forbidden')))
        expect(await failure(service.getSchedulingSettings())).toMatchObject({ status: 403 })
        expect(listener).not.toHaveBeenCalled()
        fetchMock.mockImplementationOnce(async () => respond(401, apiError(401, 'unauthenticated')))
        await failure(service.getSchedulingSettings())
        expect(listener).toHaveBeenCalledTimes(1)
    })
})

describe('real scheduling policy service', () => {
    it('getSchedulingPolicy reads /scheduling-policy', async () => {
        fetchMock.mockImplementation(async () => respond(200, { requireReason: true, defaultDurationMinutes: 60 }))
        const { getSchedulingPolicy } = await import('./policyService')
        expect(await getSchedulingPolicy()).toEqual({ requireReason: true, defaultDurationMinutes: 60 })
        expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/scheduling-policy')
    })
})
