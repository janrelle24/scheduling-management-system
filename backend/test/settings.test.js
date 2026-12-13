import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { dayOfWeek, getManilaDateStr } from '../src/utils/manilaTime.js'
import {
    createAppointmentRow,
    createTestPool,
    createUser,
    DEFAULT_PASSWORD,
    ensureSchema,
    resetSettings,
    silentLogger,
    TEST_DATABASE_URL,
} from './helpers.js'

const SETTINGS = '/api/v1/admin/scheduling-settings'
const POLICY = '/api/v1/scheduling-policy'
const suite = TEST_DATABASE_URL ? describe : describe.skip

const DEFAULT_API = {
    timezone: 'Asia/Manila',
    workingHours: [
        { label: 'Mon–Fri', daysOfWeek: [1, 2, 3, 4, 5], start: '08:00', end: '17:00' },
        { label: 'Sat–Sun', daysOfWeek: [0, 6], start: null, end: null },
    ],
    defaultDurationMinutes: 60,
    bufferMinutes: 0,
    requireReasonOnRejectCancel: true,
    emailOnDecision: true,
    sendAcknowledgement: true,
    retentionMonths: 24,
    unavailable: [],
    policyStatus: 'placeholder',
    version: '1',
}

// ---- Manila date helpers for the tests ----
const addDays = (dateStr, days) => {
    const [y, m, d] = dateStr.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
const today = () => getManilaDateStr(new Date())
// The first date with this weekday (0 = Sunday) at least `minDaysAhead` days from today
function nextWeekday(weekday, minDaysAhead = 8) {
    let date = addDays(today(), minDaysAhead)
    while (dayOfWeek(date) !== weekday) date = addDays(date, 1)
    return date
}
const iso = (date, time) => `${date}T${time}:00+08:00`

// The body the page sends: everything editable, taken from what GET returned
const bodyOf = (settings, overrides = {}) => ({
    workingHours: settings.workingHours,
    defaultDurationMinutes: settings.defaultDurationMinutes,
    bufferMinutes: settings.bufferMinutes,
    requireReasonOnRejectCancel: settings.requireReasonOnRejectCancel,
    emailOnDecision: settings.emailOnDecision,
    sendAcknowledgement: settings.sendAcknowledgement,
    retentionMonths: settings.retentionMonths,
    unavailable: settings.unavailable,
    ...overrides,
})

suite('scheduling settings API (needs TEST_DATABASE_URL)', () => {
    const pool = createTestPool()
    const app = createApp({ pool, logger: silentLogger })
    const browser = () => request.agent(app).set('X-Requested-With', 'vmasms')
    let admin, staff, adminAgent, staffAgent

    async function signIn(user) {
        const agent = browser()
        const res = await agent.post('/api/v1/auth/login').send({ email: user.email, password: user.password })
        expect(res.status).toBe(200)
        return agent
    }
    const save = (agent, body, version = '1') => agent.patch(SETTINGS).set('If-Match', `"${version}"`).send(body)
    const auditRows = async (userId, action = 'settings.changed') =>
        (await pool.query('SELECT details, entity_type, ip_address FROM audit_logs WHERE user_id = $1 AND action = $2 ORDER BY created_at', [userId, action])).rows
    const stored = async () => (await pool.query(`SELECT value, updated_by FROM system_settings WHERE key = 'scheduling'`)).rows[0]

    beforeAll(async () => {
        await ensureSchema(pool)
        admin = await createUser(pool, { role: 'administrator' })
        staff = await createUser(pool) // no permissions
        adminAgent = await signIn(admin)
        staffAgent = await signIn(staff)
    })
    // Each test starts from the default settings and an empty calendar (other test files leave confirmed
    // appointments behind, and saving reports EVERY upcoming confirmed appointment that breaks the rules).
    beforeEach(async () => {
        await resetSettings(pool)
        await pool.query('DELETE FROM appointments')
    })
    afterAll(() => pool.end())

describe('access control', () => {
    it('GET: 401 signed out, 403 for staff without settings.manage (audited), 200 for an administrator', async () => {
        expect((await browser().get(SETTINGS)).status).toBe(401)

        const denied = await staffAgent.get(SETTINGS)
        expect(denied.status).toBe(403)
        expect(denied.body.code).toBe('forbidden')
        const audit = await auditRows(staff.id, 'security.access_denied')
        expect(audit.at(-1).details).toEqual({ method: 'GET', path: SETTINGS, required: ['settings.manage'] })

        const ok = await adminAgent.get(SETTINGS)
        expect(ok.status).toBe(200)
        expect(ok.headers['cache-control']).toBe('no-store')
    })

    it('GET returns exactly the settings object the frontend uses (placeholder defaults, version as text)', async () => {
        const res = await adminAgent.get(SETTINGS)
        expect(res.body).toEqual(DEFAULT_API)
    })

    it('the permission, not the role, decides: staff WITH settings.manage may use it', async () => {
        const delegated = await createUser(pool, { permissions: ['settings.manage'] })
        const agent = await signIn(delegated)
        expect((await agent.get(SETTINGS)).status).toBe(200)
    })

    it('PATCH: 401 signed out; 403 for staff, and nothing is changed', async () => {
        expect((await browser().patch(SETTINGS).set('If-Match', '"1"').send(bodyOf(DEFAULT_API))).status).toBe(401)
        const res = await save(staffAgent, bodyOf(DEFAULT_API, { bufferMinutes: 30 }))
        expect(res.status).toBe(403)
        expect((await stored()).value.bufferMinutes).toBe(0)
    })

    it('PATCH without the CSRF header is blocked', async () => {
        const res = await request.agent(app).patch(SETTINGS).set('If-Match', '"1"').send(bodyOf(DEFAULT_API))
        expect(res.status).toBe(403)
        expect(res.body.code).toBe('csrf_failed')
    })

    it('GET /scheduling-policy: any signed-in user gets only the two values; signed out gets 401', async () => {
        expect((await browser().get(POLICY)).status).toBe(401)
        const res = await staffAgent.get(POLICY)
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ requireReason: true, defaultDurationMinutes: 60 })
    })
})

describe('saving', () => {
    it('saves a change, returns the new settings, bumps the version and writes ONE audit entry', async () => {
        const holidayDate = addDays(today(), 30)
        const before = (await auditRows(admin.id)).length
        const res = await save(
            adminAgent,
            bodyOf(DEFAULT_API, {
            defaultDurationMinutes: '45', // text boxes send strings
            bufferMinutes: 15,
            requireReasonOnRejectCancel: false,
            unavailable: [{ id: 'temp-1', label: '  Founding Day  ', date: holidayDate, start: null, end: null }],
            }),
        )
        expect(res.status).toBe(200)
        expect(res.body.changed).toBe(true)
        expect(res.body.affectedAppointments).toEqual([])
        expect(res.body.settings).toMatchObject({
            defaultDurationMinutes: 45, // a number now
            bufferMinutes: 15,
            requireReasonOnRejectCancel: false,
            version: '2',
            policyStatus: 'placeholder',
        })
        const [holiday] = res.body.settings.unavailable
        expect(holiday).toMatchObject({ label: 'Founding Day', date: holidayDate, start: null, end: null })
        expect(holiday.id).not.toBe('temp-1') // the server assigned the real id
        expect(holiday.id).toMatch(/^[0-9a-f-]{36}$/)

        // what was returned is what was stored
        expect((await adminAgent.get(SETTINGS)).body).toEqual(res.body.settings)
        expect((await stored()).updated_by).toBe(admin.id)

        const audit = await auditRows(admin.id)
        expect(audit).toHaveLength(before + 1)
        const entry = audit.at(-1)
        expect(entry.entity_type).toBe('settings')
        expect(entry.ip_address).toBeTruthy()
        expect(entry.details).toEqual({
            changes: [
            { setting: 'Default duration (minutes)', from: 60, to: 45 },
            { setting: 'Buffer between appointments (minutes)', from: 0, to: 15 },
            { setting: 'Require a reason for reject and cancel', from: true, to: false },
            ],
            added: ['Founding Day'],
            removed: [],
        })
    })

    it('the policy endpoint reflects a saved change', async () => {
        await save(adminAgent, bodyOf(DEFAULT_API, { defaultDurationMinutes: 30, requireReasonOnRejectCancel: false }))
        expect((await staffAgent.get(POLICY)).body).toEqual({ requireReason: false, defaultDurationMinutes: 30 })
    })

    it('records working-hours changes with readable text', async () => {
        const rows = structuredClone(DEFAULT_API.workingHours)
        rows[0].start = '09:00'
        rows[1].start = '10:00'
        rows[1].end = '12:00' // open Saturdays and Sundays for a morning
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { workingHours: rows }))
        expect(res.status).toBe(200)
        const { details } = (await auditRows(admin.id)).at(-1)
        expect(details.changes).toEqual([
            { setting: 'Working hours: Mon–Fri', from: '08:00–17:00', to: '09:00–17:00' },
            { setting: 'Working hours: Sat–Sun', from: 'Closed', to: '10:00–12:00' },
        ])
    })

    it('a save that changes nothing returns changed:false, writes no audit entry and keeps the version', async () => {
        const before = (await auditRows(admin.id)).length
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { defaultDurationMinutes: '60' })) // "60" is still 60
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ settings: DEFAULT_API, changed: false, affectedAppointments: [] })
        expect((await auditRows(admin.id)).length).toBe(before)
        expect((await stored()).value.version).toBe(1)
    })

    it('timezone, policy status, version and the working-hours day groups cannot be changed by a request', async () => {
        const tampered = bodyOf(DEFAULT_API, {
            bufferMinutes: 5,
            workingHours: [
            { label: 'Hacked', daysOfWeek: [0, 1, 2, 3, 4, 5, 6], start: '09:00', end: '16:00' },
            { label: 'Hacked too', daysOfWeek: [], start: null, end: null },
            ],
        })
        Object.assign(tampered, { timezone: 'UTC', policyStatus: 'approved', version: '99', id: 'x', isAdmin: true })
        const res = await save(adminAgent, tampered)
        expect(res.status).toBe(200)
        expect(res.body.settings).toMatchObject({ timezone: 'Asia/Manila', policyStatus: 'placeholder', version: '2' })
        expect(res.body.settings.workingHours).toEqual([
            { label: 'Mon–Fri', daysOfWeek: [1, 2, 3, 4, 5], start: '09:00', end: '16:00' }, // only the times changed
            { label: 'Sat–Sun', daysOfWeek: [0, 6], start: null, end: null },
        ])
        const { value } = await stored()
        expect(Object.keys(value).sort()).toEqual(
            ['bufferMinutes', 'defaultDurationMinutes', 'emailOnDecision', 'policyStatus', 'requireReasonOnRejectCancel', 'retentionMonths', 'sendAcknowledgement', 'unavailable', 'version', 'workingHours'],
        )
    })
})

describe('versions and concurrency', () => {
    it('refuses a save made from an outdated copy (409) and changes nothing', async () => {
        expect((await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 10 }), '1')).status).toBe(200) // someone saves: v2
        const audits = (await auditRows(admin.id)).length

        const stale = await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 99 }), '1') // still holding v1
        expect(stale.status).toBe(409)
        expect(stale.body).toEqual({
            status: 409,
            code: 'settings_changed',
            message: 'These settings were changed by someone else. Reload the page to see the latest version.',
            details: null,
        })
        const { value } = await stored()
        expect(value.bufferMinutes).toBe(10)
        expect(value.version).toBe(2)
        expect((await auditRows(admin.id)).length).toBe(audits)
    })

    it('accepts the version with or without quotes, and as a weak ETag', async () => {
        for (const [header, buffer] of [['1', 5], ['"2"', 10], ['W/"3"', 15]]) {
            const res = await adminAgent.patch(SETTINGS).set('If-Match', header).send(bodyOf(DEFAULT_API, { bufferMinutes: buffer }))
            expect(res.status).toBe(200)
        }
    })

    it('a missing or garbled If-Match is a 400 and nothing is saved', async () => {
        const body = bodyOf(DEFAULT_API, { bufferMinutes: 20 })
        const missing = await adminAgent.patch(SETTINGS).send(body)
        expect(missing.status).toBe(400)
        expect(missing.body.code).toBe('version_required')
        for (const header of ['abc', '', '"1" "2"', '-1', '1.5']) {
            expect((await adminAgent.patch(SETTINGS).set('If-Match', header).send(body)).status).toBe(400)
        }
        expect((await stored()).value.version).toBe(1)
    })

    it('a no-change save needs no matching version (nothing is overwritten)', async () => {
        await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 10 })) // v2
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 10 }), '1') // stale, but identical content
        expect(res.status).toBe(200)      
        expect(res.body.changed).toBe(false)
    })

    it('two simultaneous saves of the same version: exactly one wins, the other gets 409', async () => {
        const before = (await auditRows(admin.id)).length
        const [a, b] = await Promise.all([
            save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 10 })),
            save(adminAgent, bodyOf(DEFAULT_API, { defaultDurationMinutes: 30 })),
        ])
        expect([a.status, b.status].sort()).toEqual([200, 409])
        expect((await stored()).value.version).toBe(2)
        expect((await auditRows(admin.id)).length).toBe(before + 1)
    })

    it('a save that arrives while another save is still in progress WAITS for it, then gets 409', async () => {
      // Deterministic version of the race: a second connection is "mid-save" (it holds the row lock).
        const other = await pool.connect()
        try {
            await other.query('BEGIN')
            await other.query(`SELECT 1 FROM system_settings WHERE key = 'scheduling' FOR UPDATE`)

            let finished = false
            const pending = save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 10 })).then((res) => {
            finished = true
            return res
            })
            await new Promise((resolve) => setTimeout(resolve, 400))
            expect(finished).toBe(false) // it is waiting for the other save, not racing past it

            // the other save finishes: version 2
            await other.query(`UPDATE system_settings SET value = jsonb_set(value, '{version}', '2') WHERE key = 'scheduling'`)
            await other.query('COMMIT')

            const res = await pending
            expect(res.status).toBe(409) // it noticed the version moved on; it did NOT overwrite
            expect((await stored()).value.bufferMinutes).toBe(0)
        } finally {
            other.release()
        }
    })

    it('rolls everything back if the audit entry cannot be written', async () => {
        await pool.query(`CREATE OR REPLACE FUNCTION test_fail_settings_audit() RETURNS trigger AS $$
            BEGIN RAISE EXCEPTION 'forced failure'; END; $$ LANGUAGE plpgsql`)
        await pool.query(`CREATE TRIGGER test_fail_settings_audit BEFORE INSERT ON audit_logs
            FOR EACH ROW WHEN (NEW.action = 'settings.changed') EXECUTE FUNCTION test_fail_settings_audit()`)
        try {
            const res = await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 45 }))
            expect(res.status).toBe(500)
            expect(res.body.code).toBe('server_error')
            const { value } = await stored()
            expect(value.bufferMinutes).toBe(0) // the update was undone
            expect(value.version).toBe(1)
        } finally {
            await pool.query('DROP TRIGGER test_fail_settings_audit ON audit_logs')
            await pool.query('DROP FUNCTION test_fail_settings_audit()')
        }
        expect((await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 45 }))).status).toBe(200) // and it works again
    })
})

describe('unavailable periods', () => {
        it('sorts them by date then start time and trims labels', async () => {
        const later = addDays(today(), 40)
        const sooner = addDays(today(), 20)
        const res = await save(
            adminAgent,
            bodyOf(DEFAULT_API, {
            unavailable: [
                { id: 'n1', label: 'Later', date: later, start: null, end: null },
                { id: 'n2', label: 'Sooner afternoon', date: sooner, start: '13:00', end: '15:00' },
                { id: 'n3', label: 'Sooner morning', date: sooner, start: '09:00', end: '10:00' },
            ],
            }),
        )
        expect(res.body.settings.unavailable.map((entry) => entry.label)).toEqual(['Sooner morning', 'Sooner afternoon', 'Later'])
        })

        it('refuses a NEW period in the past, even under an invented id', async () => {
        const yesterday = addDays(today(), -1)
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { unavailable: [{ id: 'not-known', label: 'Old', date: yesterday, start: null, end: null }] }))
        expect(res.status).toBe(422)
        expect(res.body.details.fieldErrors).toEqual({ 'unavailable.0.date': 'Choose a date that is not in the past.' })
        })  

        it('keeps an EXISTING period that is now in the past, and audits edits and removals', async () => {
        const yesterday = addDays(today(), -1)
        await resetSettings(pool, { unavailable: [{ id: 'old-1', label: 'Old closure', date: yesterday, start: null, end: null }] })
        const current = (await adminAgent.get(SETTINGS)).body

        // unrelated change: the old period survives untouched
        const kept = await save(adminAgent, bodyOf(current, { bufferMinutes: 5 }))
        expect(kept.status).toBe(200)
        expect(kept.body.settings.unavailable).toEqual([{ id: 'old-1', label: 'Old closure', date: yesterday, start: null, end: null }])

        // edit its label
        const edited = await save(adminAgent, bodyOf(kept.body.settings, { unavailable: [{ ...kept.body.settings.unavailable[0], label: 'Renamed' }] }), '2')
        expect(edited.status).toBe(200)
        expect((await auditRows(admin.id)).at(-1).details).toEqual({ changes: [], added: [], removed: [], editedPeriods: true })

        // remove it
        const removed = await save(adminAgent, bodyOf(edited.body.settings, { unavailable: [] }), '3')
        expect(removed.status).toBe(200)
        expect((await auditRows(admin.id)).at(-1).details).toEqual({ changes: [], added: [], removed: ['Renamed'] })
        })
})

describe('validation (same messages and paths as the frontend)', () => {
    const future = () => addDays(today(), 30)
    const cases = [
        ['duration below minimum', { defaultDurationMinutes: 14 }, { defaultDurationMinutes: 'Enter a whole number of minutes from 15 to 480.' }],
        ['duration above maximum', { defaultDurationMinutes: 481 }, { defaultDurationMinutes: 'Enter a whole number of minutes from 15 to 480.' }],
        ['duration with a decimal', { defaultDurationMinutes: '4.5' }, { defaultDurationMinutes: 'Enter a whole number of minutes from 15 to 480.' }],
        ['duration not a number', { defaultDurationMinutes: 'abc' }, { defaultDurationMinutes: 'Enter a whole number of minutes from 15 to 480.' }],
        ['duration empty', { defaultDurationMinutes: '' }, { defaultDurationMinutes: 'Enter a whole number of minutes from 15 to 480.' }],
        ['duration missing', { defaultDurationMinutes: undefined }, { defaultDurationMinutes: 'Enter a whole number of minutes from 15 to 480.' }],
        ['buffer negative', { bufferMinutes: -1 }, { bufferMinutes: 'Enter a whole number of minutes from 0 to 240.' }],
        ['buffer too large', { bufferMinutes: 241 }, { bufferMinutes: 'Enter a whole number of minutes from 0 to 240.' }],
        ['retention zero', { retentionMonths: 0 }, { retentionMonths: 'Enter a whole number of months from 1 to 120.' }],
        ['retention too large', { retentionMonths: '121' }, { retentionMonths: 'Enter a whole number of months from 1 to 120.' }],
        ['yes/no field is text', { requireReasonOnRejectCancel: 'yes' }, { requireReasonOnRejectCancel: 'Choose yes or no.' }],
        ['yes/no field missing', { emailOnDecision: undefined }, { emailOnDecision: 'Choose yes or no.' }],
        ['unavailable is not a list', { unavailable: 'none' }, { unavailable: 'The unavailable periods are not valid.' }],
        ['working hours is not a list', { workingHours: 'x' }, { workingHours: 'The working-hours rows do not match.' }],
        ['too few working-hours rows', { workingHours: [{ start: '08:00', end: '17:00' }] }, { workingHours: 'The working-hours rows do not match.' }],
        ['too many working-hours rows', { workingHours: [{}, {}, {}] }, { workingHours: 'The working-hours rows do not match.' }],
        ['end before start', { workingHours: [{ start: '09:00', end: '08:00' }, {}] }, { 'workingHours.0.end': 'The end time must be after the start time.' }],
        ['not 15-minute steps', { workingHours: [{ start: '08:10', end: '17:00' }, {}] }, { 'workingHours.0.start': 'Use 15-minute steps.' }],
        ['not a time', { workingHours: [{ start: 'ab:cd', end: '17:00' }, {}] }, { 'workingHours.0.start': 'Enter a valid time.' }],
        [
            'only a start time (so no day is open either)',
            { workingHours: [{ start: '08:00', end: null }, {}] },
            { 'workingHours.0.end': 'Enter both times, or mark the day as closed.', workingHours: 'The office must be open at least one day a week.' },
        ],
        ['closed every day', { workingHours: [{ start: null, end: null }, { start: '', end: '' }] }, { workingHours: 'The office must be open at least one day a week.' }],
        ['period without a label', { unavailable: [{ id: 'a', label: '   ', date: future(), start: null, end: null }] }, { 'unavailable.0.label': 'Enter a label.' }],
        ['period label too long', { unavailable: [{ id: 'a', label: 'x'.repeat(101), date: future(), start: null, end: null }] }, { 'unavailable.0.label': 'Use 100 characters or fewer.' }],
        ['period date invalid', { unavailable: [{ id: 'a', label: 'Holiday', date: '2026-02-30', start: null, end: null }] }, { 'unavailable.0.date': 'Enter a valid date.' }],
        ['period date missing', { unavailable: [{ id: 'a', label: 'Holiday', start: null, end: null }] }, { 'unavailable.0.date': 'Choose a date.' }],
        ['period with only a start', { unavailable: [{ id: 'a', label: 'Holiday', date: future(), start: '09:00', end: null }] }, { 'unavailable.0.end': 'Enter both times, or leave both empty for the whole day.' }],
        [
            'duplicate period ids',
            { unavailable: [{ id: 'a', label: 'One', date: future(), start: null, end: null }, { id: 'a', label: 'Two', date: future(), start: null, end: null }] },
            { 'unavailable.1.id': 'This entry appears more than once.' },
        ],
        [
            'too many periods',
            { unavailable: Array.from({ length: 501 }, (_, i) => ({ id: `e${i}`, label: 'x', date: future(), start: null, end: null })) },
            { unavailable: 'Use 500 entries or fewer.' },
        ],
    ]

        it.each(cases)('%s -> 422', async (name, overrides, expected) => {
        const res = await save(adminAgent, bodyOf(DEFAULT_API, overrides))
        expect(res.status).toBe(422)
        expect(res.body.code).toBe('validation_failed')
        expect(res.body.message).toBe('Please correct the highlighted fields.')
        expect(res.body.details.fieldErrors).toEqual(expected)
        expect((await stored()).value.version).toBe(1) // nothing saved
        })

        it('reports several problems at once', async () => {
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { defaultDurationMinutes: 1, bufferMinutes: 999, retentionMonths: 'x' }))
        expect(Object.keys(res.body.details.fieldErrors).sort()).toEqual(['bufferMinutes', 'defaultDurationMinutes', 'retentionMonths'])
        })

        it('never crashes on strange bodies (null entries, wrong types, empty or non-object body)', async () => {
        const strange = [
            bodyOf(DEFAULT_API, { unavailable: [null] }),
            bodyOf(DEFAULT_API, { unavailable: [{ id: 5, label: 7, date: [] }] }),
            bodyOf(DEFAULT_API, { workingHours: [null, null] }),
            bodyOf(DEFAULT_API, { defaultDurationMinutes: { $gt: 1 } }),
            {},
            [],
        ]
        for (const body of strange) {
            const res = await adminAgent.patch(SETTINGS).set('If-Match', '"1"').set('Content-Type', 'application/json').send(JSON.stringify(body))
            expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(422)
            expect(res.body.code).toBe('validation_failed')
        }
        // a bare JSON string is refused by the JSON parser itself, before validation
        const bare = await adminAgent.patch(SETTINGS).set('If-Match', '"1"').set('Content-Type', 'application/json').send('"text"')
        expect(bare.status).toBe(400)
        expect(bare.body.code).toBe('invalid_json')
        expect((await stored()).value.version).toBe(1)
        })
})

describe('affected appointments (reported, never cancelled)', () => {
    let wed, thu, fri, tue, sat
    beforeAll(() => {
        ;[wed, thu, fri, tue, sat] = [3, 4, 5, 2, 6].map((weekday) => nextWeekday(weekday, 8))
    })
    const make = (date, from, to, extra = {}) => createAppointmentRow(pool, { start: iso(date, from), end: iso(date, to), userId: admin.id, ...extra })
    const statusOf = async (id) => (await pool.query('SELECT status FROM appointments WHERE id = $1', [id])).rows[0].status

    it('reports appointments outside the NEW working hours, in time order, with reasons', async () => {
        const early = await make(wed, '08:00', '09:00')
        await make(wed, '10:00', '11:00') // fine under 09:00-16:00
        const late = await make(wed, '15:30', '16:30')
        const rows = structuredClone(DEFAULT_API.workingHours)
        rows[0].start = '09:00'
        rows[0].end = '16:00'
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { workingHours: rows }))

        expect(res.status).toBe(200)
        expect(res.body.affectedAppointments).toEqual([
            { id: early.id, requestId: early.requestId, referenceNumber: early.referenceNumber, startAt: iso(wed, '08:00'), endAt: iso(wed, '09:00'), reason: 'outside_hours' },
            { id: late.id, requestId: late.requestId, referenceNumber: late.referenceNumber, startAt: iso(wed, '15:30'), endAt: iso(wed, '16:30'), reason: 'outside_hours' },
        ])
    })

    it('reports a new holiday (unavailable_day) and a new partial period (unavailable_period)', async () => {
        const onHoliday = await make(thu, '09:00', '10:00')
        const inPartial = await make(fri, '13:00', '14:00')
        await make(fri, '09:00', '10:00') // before the partial period: fine
        const res = await save(
            adminAgent,
            bodyOf(DEFAULT_API, {
            unavailable: [
                { id: 'n1', label: 'Holiday', date: thu, start: null, end: null },
                { id: 'n2', label: 'Meeting', date: fri, start: '13:30', end: '17:00' },
            ],
            }),
        )
        expect(res.body.affectedAppointments.map(({ id, reason }) => ({ id, reason }))).toEqual([
            { id: onHoliday.id, reason: 'unavailable_day' },
            { id: inPartial.id, reason: 'unavailable_period' },
        ])
    })

    it('reports an appointment that is closer to the previous one than the new buffer allows', async () => {
        await make(tue, '09:00', '10:00')
        const second = await make(tue, '10:15', '11:15') // a 15-minute gap
        const tight = await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 30 }))
        expect(tight.body.affectedAppointments.map(({ id, reason }) => ({ id, reason }))).toEqual([{ id: second.id, reason: 'buffer' }])

        const roomy = await save(adminAgent, bodyOf(tight.body.settings, { bufferMinutes: 15 }), '2')
        expect(roomy.body.affectedAppointments).toEqual([]) // exactly the buffer is allowed
    })

    it('reports a confirmed appointment on a closed day', async () => {
        const onSaturday = await make(sat, '10:00', '11:00')
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 5 }))
        expect(res.body.affectedAppointments.map(({ id, reason }) => ({ id, reason }))).toEqual([{ id: onSaturday.id, reason: 'closed_day' }])
    })

    it('ignores cancelled and completed appointments, and ones that have already ended', async () => {
        await make(sat, '10:00', '11:00', { status: 'cancelled' })
        await make(sat, '12:00', '13:00', { status: 'completed' })
        const past = addDays(today(), -10)
        await createAppointmentRow(pool, { start: iso(past, '10:00'), end: iso(past, '11:00'), userId: admin.id })
        const res = await save(adminAgent, bodyOf(DEFAULT_API, { bufferMinutes: 5 }))
        expect(res.body.affectedAppointments).toEqual([])
    })

    it('never cancels or changes them', async () => {
        const a = await make(sat, '10:00', '11:00')
        const b = await make(wed, '08:00', '09:00')
        const rows = structuredClone(DEFAULT_API.workingHours)
        rows[0].start = '10:00'
        await save(adminAgent, bodyOf(DEFAULT_API, { workingHours: rows }))
        expect(await statusOf(a.id)).toBe('confirmed')
        expect(await statusOf(b.id)).toBe('confirmed')
    })

    it('a save that changes nothing reports nothing, even if some appointment is already outside the rules', async () => {
        await make(sat, '10:00', '11:00')
        const res = await save(adminAgent, bodyOf(DEFAULT_API))
        expect(res.body).toMatchObject({ changed: false, affectedAppointments: [] })
        })
    })
})
