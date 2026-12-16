import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { submissionLockKey } from '../src/repositories/requests.repository.js'
import { submitPublicRequest } from '../src/services/publicRequests.service.js'
import { dayOfWeek, fromManila, getManilaDateStr, getManilaTimeStr } from '../src/utils/manilaTime.js'
import { REFERENCE_PATTERN } from '../src/utils/referenceNumber.js'
import { createAppointmentRow, createTestPool, createUser, ensureSchema, resetSettings, silentLogger, TEST_DATABASE_URL } from './helpers.js'

const URL = '/api/v1/public/appointment-requests'
const suite = TEST_DATABASE_URL ? describe : describe.skip

// ---- Manila date helpers (the tests must not depend on today's date) ----
const addDays = (dateStr, days) => {
    const [y, m, d] = dateStr.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
const today = () => getManilaDateStr(new Date())
function nextWeekday(weekday, minDaysAhead = 8) {
    let date = addDays(today(), minDaysAhead)
    while (dayOfWeek(date) !== weekday) date = addDays(date, 1)
    return date
}
const TUESDAY = () => nextWeekday(2)
let counter = 0
// A phone number nobody else in the test run used (the duplicate rule would otherwise treat it as the same person)
const REF_CHARS = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
const uniqueRef = () => `REQ-2026-${Array.from({ length: 6 }, () => REF_CHARS[Math.floor(Math.random() * REF_CHARS.length)]).join('')}`
const uniqueDigits = () => String(Math.floor(1_000_000_000 + Math.random() * 8_999_999_999))
const uniqueEmail = () => `requester${(counter += 1)}-${Math.random().toString(36).slice(2, 8)}@example.com`

const valid = (overrides = {}) => ({
    fullName: 'Maria Santos',
    email: uniqueEmail(),
    phone: '',
    purpose: 'Courtesy call on the Vice Mayor',
    date: TUESDAY(),
    startTime: '10:00',
    ...overrides,
})

suite('public appointment request intake (needs TEST_DATABASE_URL)', () => {
    const pool = createTestPool()
    // A fresh app has fresh rate-limit counters (10 per IP): tests that send many requests make their own.
    const makeApp = () => createApp({ pool, logger: silentLogger })
    const post = (app, body, headers = { 'X-Requested-With': 'vmasms' }) => request(app).post(URL).set(headers).send(body)
    const rowsFor = async (email) => (await pool.query('SELECT * FROM appointment_requests WHERE lower(requester_email) = lower($1)', [email])).rows
    const countAll = async (table) => Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count)
    let admin

    beforeAll(async () => {
        await ensureSchema(pool)
        admin = await createUser(pool, { role: 'administrator' })
    })
    beforeEach(async () => {
        await resetSettings(pool)
        await pool.query('DELETE FROM appointments')
    })
    afterAll(() => pool.end())

describe('a valid submission', () => {
    it('saves a pending online request and returns only what the confirmation page needs', async () => {
        const body = valid({ fullName: '  Maria   Santos  ', purpose: '  Courtesy call  ', startTime: '10:00' })
        const res = await post(makeApp(), body)

        expect(res.status).toBe(201)
        expect(res.body).toEqual({
            referenceNumber: expect.stringMatching(REFERENCE_PATTERN),
            status: 'pending',
            preferredStartAt: `${body.date}T10:00:00+08:00`,
            preferredEndAt: `${body.date}T11:00:00+08:00`,
            requesterEmail: body.email,
            acknowledgement: 'queued',
            timeMayBeUnavailable: false,
        })
      // no internal ids anywhere
        expect(JSON.stringify(res.body)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/)

        const [row] = await rowsFor(body.email)
        expect(row).toMatchObject({
            reference_number: res.body.referenceNumber,
            source: 'online',
            status: 'pending',
            encoded_by: null,
            requester_name: 'Maria   Santos', // trimmed, inner spacing as typed
            requester_phone: null,
            purpose: 'Courtesy call',
            internal_notes: null,
        })
        expect(row.preferred_start_at.toISOString()).toBe(fromManila(body.date, '10:00').toISOString())
        expect(row.preferred_end_at.toISOString()).toBe(fromManila(body.date, '11:00').toISOString())
    })

    it('writes the history row (null → pending), the queued acknowledgement and an anonymous audit entry', async () => {
        const body = valid()
        const res = await post(makeApp(), body)
        const [row] = await rowsFor(body.email)

        const history = (await pool.query('SELECT old_status, new_status, changed_by, appointment_id FROM appointment_status_history WHERE request_id = $1', [row.id])).rows
        expect(history).toEqual([{ old_status: null, new_status: 'pending', changed_by: null, appointment_id: null }])

        const mail = (await pool.query('SELECT recipient_email, template_key, status, attempt_count, sent_at FROM email_notifications WHERE request_id = $1', [row.id])).rows
        expect(mail).toEqual([{ recipient_email: body.email, template_key: 'acknowledgement', status: 'queued', attempt_count: 0, sent_at: null }])

        const audit = (await pool.query(`SELECT user_id, entity_type, entity_id, details, ip_address FROM audit_logs WHERE action = 'request.created' AND entity_id = $1`, [row.id])).rows
        expect(audit).toHaveLength(1)
        expect(audit[0]).toMatchObject({ user_id: null, entity_type: 'request', details: { source: 'online' } })
        expect(audit[0].ip_address).toBeTruthy()
        expect(res.body.referenceNumber).toMatch(REFERENCE_PATTERN)
    })

    it('uses the CURRENT default duration from the settings for the end time', async () => {
        await resetSettings(pool, { defaultDurationMinutes: 45 })
        const body = valid()
        const res = await post(makeApp(), body)
        expect(res.body.preferredEndAt).toBe(`${body.date}T10:45:00+08:00`)
    })

    it('a phone number alone is enough, and then no acknowledgement is queued', async () => {
        const n = uniqueDigits()
        const phone = `+63 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`
        const body = valid({ email: '', phone })
        const res = await post(makeApp(), body)
        expect(res.status).toBe(201)
        expect(res.body).toMatchObject({ requesterEmail: null, acknowledgement: 'none' })
        const { rows } = await pool.query(`SELECT id, requester_email, requester_phone FROM appointment_requests WHERE reference_number = $1`, [res.body.referenceNumber])
        expect(rows[0]).toMatchObject({ requester_email: null, requester_phone: phone })
        expect((await pool.query('SELECT 1 FROM email_notifications WHERE request_id = $1', [rows[0].id])).rowCount).toBe(0)
    })

    it('no acknowledgement either when the office has switched it off', async () => {
        await resetSettings(pool, { sendAcknowledgement: false })
        const body = valid()
        const res = await post(makeApp(), body)
        expect(res.status).toBe(201)
        expect(res.body.acknowledgement).toBe('none')
        expect((await pool.query('SELECT 1 FROM email_notifications WHERE recipient_email = $1', [body.email])).rowCount).toBe(0)
    })

    it('accepts null for the empty contact field (as well as an empty string)', async () => {
        const res = await post(makeApp(), valid({ phone: null }))
        expect(res.status).toBe(201)
    })

    it('removes control characters (a NUL byte would crash the database) but keeps line breaks in the purpose', async () => {
        const body = valid({ fullName: 'Ana\u0000 Lo\u0007pez', purpose: 'Line one\r\nLine two\u0000\tTabbed', email: ` ${uniqueEmail()} ` })
        const res = await post(makeApp(), body)
        expect(res.status).toBe(201)
        const { rows } = await pool.query('SELECT requester_name, purpose, requester_email FROM appointment_requests WHERE reference_number = $1', [res.body.referenceNumber])
        expect(rows[0].requester_name).toBe('Ana Lopez')
        expect(rows[0].purpose).toBe('Line one\nLine two\tTabbed')
        expect(rows[0].requester_email).toBe(body.email.trim())
    })

    it('stores hostile text literally and harmlessly', async () => {
        const purpose = `'); DROP TABLE users; -- <script>alert(1)</script>`
        const res = await post(makeApp(), valid({ purpose }))
        expect(res.status).toBe(201)
        const { rows } = await pool.query('SELECT purpose FROM appointment_requests WHERE reference_number = $1', [res.body.referenceNumber])
        expect(rows[0].purpose).toBe(purpose)
        expect(await countAll('users')).toBeGreaterThan(0)
    })

    it('a pending request reserves nothing: different people may ask for the same time', async () => {
        const app = makeApp()
        const date = TUESDAY()
        expect((await post(app, valid({ date }))).status).toBe(201)
        expect((await post(app, valid({ date }))).status).toBe(201)
    })

    it('needs no sign-in, and ignores a session cookie that is sent anyway', async () => {
        const res = await request(makeApp()).post(URL).set('X-Requested-With', 'vmasms').set('Cookie', 'vmasms_session=garbage').send(valid())
        expect(res.status).toBe(201)
        expect(res.headers['cache-control']).toBe('no-store')
    })

    it('needs the CSRF header like every write', async () => {
        const res = await post(makeApp(), valid(), {})
        expect(res.status).toBe(403)
        expect(res.body.code).toBe('csrf_failed')
    })
})

describe('validation (same messages and fields as the frontend)', () => {
    const MISSING_CONTACT = 'Enter a valid email or provide a phone number.'
    const cases = [
        ['name too short', { fullName: 'A' }, { fullName: 'Enter your full name.' }],
        ['name only spaces', { fullName: '    ' }, { fullName: 'Enter your full name.' }],
        ['name too long', { fullName: 'x'.repeat(151) }, { fullName: 'Name must be 150 characters or fewer.' }],
        ['name missing', { fullName: undefined }, { fullName: 'Enter your full name.' }],
        ['name not text', { fullName: 42 }, { fullName: 'Enter your full name.' }],
        ['neither email nor phone (API-02)', { email: '', phone: '' }, { email: MISSING_CONTACT }],
        ['neither given at all', { email: undefined, phone: undefined }, { email: MISSING_CONTACT }],
        ['email only spaces and no phone', { email: '   ', phone: '' }, { email: MISSING_CONTACT }],
        ['email malformed', { email: 'not-an-email' }, { email: 'Enter a valid email address.' }],
        ['email too long', { email: `${'x'.repeat(250)}@example.com` }, { email: 'Enter a valid email address.' }],
        ['bad email, good phone: still an error for the email', { email: 'nope', phone: '0917 123 4567' }, { email: 'Enter a valid email address.' }],
        ['phone with letters', { email: '', phone: 'call me' }, { phone: 'Enter a valid phone number.' }],
        ['phone too short', { email: '', phone: '12345' }, { phone: 'Enter a valid phone number.' }],
        ['phone too long (16 digits)', { email: '', phone: '1234567890123456' }, { phone: 'Enter a valid phone number.' }],
        ['phone text longer than the database allows', { email: '', phone: `0917 ${' '.repeat(40)} 1234567` }, { phone: 'Enter a valid phone number.' }],
        ['purpose empty', { purpose: '' }, { purpose: 'Describe the purpose of your appointment.' }],
        ['purpose too long', { purpose: 'x'.repeat(501) }, { purpose: 'Purpose must be 500 characters or fewer.' }],
        ['purpose far too long', { purpose: 'x'.repeat(20001) }, { purpose: 'Purpose must be 500 characters or fewer.' }],
        ['date missing', { date: undefined }, { date: 'Choose a preferred date.' }],
        ['date empty', { date: '' }, { date: 'Choose a preferred date.' }],
        ['date not a date', { date: 'banana' }, { date: 'Enter a valid date.' }],
        ['date that does not exist', { date: '2027-02-30' }, { date: 'Enter a valid date.' }],
        ['date in the past', { date: addDays(today(), -1) }, { date: 'Choose a date that is not in the past.' }],
        ['time missing', { startTime: undefined }, { startTime: 'Choose a preferred start time.' }],
        ['time impossible', { startTime: '25:00' }, { startTime: 'Enter a valid time.' }],
        ['time badly written', { startTime: '9:5' }, { startTime: 'Enter a valid time.' }],
        [
            'several problems at once',
            { fullName: '', email: '', phone: '', purpose: '', date: '', startTime: '' },
            { fullName: 'Enter your full name.', email: MISSING_CONTACT, purpose: 'Describe the purpose of your appointment.', date: 'Choose a preferred date.', startTime: 'Choose a preferred start time.' },
        ],
    ]

    it.each(cases)('%s -> 422 and nothing is saved', async (name, overrides, expected) => {
        const before = await countAll('appointment_requests')
        const res = await post(makeApp(), valid(overrides))
        expect(res.status).toBe(422)
        expect(res.body.code).toBe('validation_failed')
        expect(res.body.message).toBe('Please correct the highlighted fields.')
        expect(res.body.details.fieldErrors).toEqual(expected)
        expect(await countAll('appointment_requests')).toBe(before)
    })

    it('a time that has already passed today is refused', async () => {
        const now = new Date()
        const [hour, minute] = getManilaTimeStr(now).split(':').map(Number)
        if (hour === 0) return // just after midnight there is no earlier time today to try
        const earlier = `${String(hour - 1).padStart(2, '0')}:${String(minute - (minute % 15)).padStart(2, '0')}`
        const res = await post(makeApp(), valid({ date: today(), startTime: earlier }))
        expect(res.status).toBe(422)
        expect(res.body.details.fieldErrors.startTime).toBe('Choose a time that has not passed.')
    })

    it('accepts boundary values: 500-character purpose, 150-character name, a leap day', async () => {
        const app = makeApp()
        expect((await post(app, valid({ purpose: 'p'.repeat(500), fullName: 'n'.repeat(150) }))).status).toBe(201)
        const leap = valid({ date: '2028-02-29' }) // a Tuesday far in the future
        expect([201, 422]).toContain((await post(app, leap)).status) // 201 unless the office is closed that day: never a crash
    })

    it('accepts a phone number written the usual ways', async () => {
        const app = makeApp()
        for (const format of [(n) => `+63 (${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`, (n) => `0${n}`, (n) => `${n.slice(0, 3)}.${n.slice(3, 6)}.${n.slice(6)}`]) {
            const phone = format(uniqueDigits())
            const res = await post(app, valid({ email: '', phone }))
            expect(res.status, phone).toBe(201)
        }
    })

    it('never crashes on strange bodies', async () => {
        const app = makeApp()
        const strange = [{}, [], { fullName: null, purpose: null, date: null, startTime: null }, { fullName: {}, email: [], phone: {} }, { purpose: ['a'] }]
        for (const body of strange) {
            const res = await request(app).post(URL).set('X-Requested-With', 'vmasms').set('Content-Type', 'application/json').send(JSON.stringify(body))
            expect(res.status, JSON.stringify(body)).toBe(422)
        }
        const bare = await request(app).post(URL).set('X-Requested-With', 'vmasms').set('Content-Type', 'application/json').send('"text"')
        expect(bare.status).toBe(400)
    })

    it('refuses an oversized body', async () => {
        const res = await post(makeApp(), valid({ purpose: 'x'.repeat(200 * 1024) }))
        expect(res.status).toBe(413)
    })
})

describe('office rules (from the real settings; messages never say WHY)', () => {
    const ask = (overrides) => post(makeApp(), valid(overrides))
    const rejected = (res) => {
        expect(res.status).toBe(422)
        return res.body.details.fieldErrors
    }

    it('refuses a closed day with a generic message', async () => {
        expect(rejected(await ask({ date: nextWeekday(6) }))).toEqual({ date: 'The office is closed on that day. Please choose a working day.' })
        expect(rejected(await ask({ date: nextWeekday(0) }))).toEqual({ date: 'The office is closed on that day. Please choose a working day.' })
    })

    it('refuses times outside office hours, and a time whose END falls after closing', async () => {
        const hours = { startTime: 'Choose a time within office hours (8:00 AM–5:00 PM).' }
        expect(rejected(await ask({ startTime: '07:45' }))).toEqual(hours)
        expect(rejected(await ask({ startTime: '17:00' }))).toEqual(hours)
        expect(rejected(await ask({ startTime: '16:30' }))).toEqual(hours) // 60 minutes would end at 17:30
    })

    it('allows the edges: opening time, and ending exactly at closing time', async () => {
        const app = makeApp()
        expect((await post(app, valid({ startTime: '08:00' }))).status).toBe(201)
        expect((await post(app, valid({ startTime: '16:00' }))).status).toBe(201)
    })

    it('refuses a holiday and an unavailable period without revealing the reason', async () => {
        const date = TUESDAY()
        const holiday = nextWeekday(3)
        await resetSettings(pool, {
            unavailable: [
            { id: 'h1', label: 'Secret Staff Retreat', date: holiday, start: null, end: null },
            { id: 'p1', label: 'Private Medical Appointment', date, start: '13:00', end: '15:00' },
            ],
        })
        const day = await ask({ date: holiday })
        expect(rejected(day)).toEqual({ date: 'The office is unavailable on that day. Please choose another date.' })
        const period = await ask({ date, startTime: '14:00' })
        expect(rejected(period)).toEqual({ startTime: 'The office is unavailable at that time. Please choose another time.' })
        for (const res of [day, period]) expect(JSON.stringify(res.body)).not.toMatch(/Retreat|Medical/)

        const app = makeApp()
        expect((await post(app, valid({ date, startTime: '12:00' }))).status).toBe(201) // ends exactly when the period starts
        expect((await post(app, valid({ date, startTime: '15:00' }))).status).toBe(201)
    })

    it('follows the settings the moment an administrator changes them', async () => {
        const body = valid({ startTime: '16:00' })
        expect((await post(makeApp(), body)).status).toBe(201)
        const rows = structuredClone((await pool.query(`SELECT value FROM system_settings WHERE key = 'scheduling'`)).rows[0].value.workingHours)
        rows[0].end = '16:30' // 16:00 + 60 minutes no longer fits
        await resetSettings(pool, { workingHours: rows })
        expect(rejected(await post(makeApp(), { ...body, email: uniqueEmail() }))).toEqual({
            startTime: 'Choose a time within office hours (8:00 AM–4:30 PM).',
        })
    })

    it('stores the right instant around Manila midnight (00:30 Manila is the PREVIOUS day in UTC)', async () => {
        const rows = [
            { label: 'Mon–Fri', daysOfWeek: [1, 2, 3, 4, 5], start: '00:00', end: '23:45' },
            { label: 'Sat–Sun', daysOfWeek: [0, 6], start: null, end: null },
        ]
        await resetSettings(pool, { workingHours: rows, defaultDurationMinutes: 15 })
        const date = TUESDAY()
        const app = makeApp()
        const res = await post(app, valid({ date, startTime: '00:30' }))
        expect(res.status).toBe(201)
        const { rows: saved } = await pool.query('SELECT preferred_start_at FROM appointment_requests WHERE reference_number = $1', [res.body.referenceNumber])
        expect(saved[0].preferred_start_at.toISOString()).toBe(`${addDays(date, -1)}T16:30:00.000Z`)
        expect(res.body.preferredStartAt).toBe(`${date}T00:30:00+08:00`)
        expect((await post(app, valid({ date, startTime: '23:30' }))).status).toBe(201) // 23:30–23:45
        expect((await post(app, valid({ date, startTime: '23:45' }))).status).toBe(422) // would end at midnight (the next day)
    })
})

describe('likely duplicates', () => {
    const body = () => valid({ phone: '' })

    it('the same email and time twice: the second is refused (409) and nothing new is saved', async () => {
        const app = makeApp()
        const first = body()
        const ok = await post(app, first)
        const again = await post(app, { ...first, fullName: 'Someone Typing Again' })
        expect(again.status).toBe(409)
        expect(again.body).toEqual({ status: 409, code: 'duplicate_submission', message: 'A request with these details was just received.', details: null })
        expect(await rowsFor(first.email)).toHaveLength(1)
        expect(ok.status).toBe(201)
    })

    it('matches the email ignoring letter case', async () => {
        const app = makeApp()
        const first = body()
        await post(app, first)
        expect((await post(app, { ...first, email: first.email.toUpperCase() })).status).toBe(409)
    })

    it('matches the same phone digits however they are written', async () => {
        const app = makeApp()
        const n = uniqueDigits() // ten digits
        const first = valid({ email: '', phone: `+63 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}` })
        expect((await post(app, first)).status).toBe(201)
        expect((await post(app, { ...first, phone: `(+63) ${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6)}` })).status).toBe(409)
    })

    it('the phone alone matches even when the email differs', async () => {
        const app = makeApp()
        const first = valid({ email: uniqueEmail(), phone: '0917 555 0101' })
        await post(app, first)
        expect((await post(app, { ...first, email: uniqueEmail() })).status).toBe(409)
    })

    it('a different time, or a different person, is not a duplicate', async () => {
        const app = makeApp()
        const first = body()
        await post(app, first)
        expect((await post(app, { ...first, startTime: '11:00' })).status).toBe(201)
        expect((await post(app, { ...first, email: uniqueEmail() })).status).toBe(201)
    })

    it('an older request (past the 10-minute window) or one no longer pending is not a duplicate', async () => {
        const app = makeApp()
        const first = body()
        const res = await post(app, first)
        await pool.query(`UPDATE appointment_requests SET created_at = now() - interval '11 minutes' WHERE lower(requester_email) = $1`, [first.email.toLowerCase()])
        expect((await post(app, first)).status).toBe(201) // the first one is older than the window now

        await pool.query(`UPDATE appointment_requests SET status = 'confirmed' WHERE lower(requester_email) = $1`, [first.email.toLowerCase()])
        expect((await post(app, first)).status).toBe(201) // none of them is pending any more
        expect(res.status).toBe(201)
        expect(await rowsFor(first.email)).toHaveLength(3)
    })

    it('an in-person request does not count as a duplicate of an online one', async () => {
        const first = body()
        await pool.query(
            `INSERT INTO appointment_requests (reference_number, source, requester_name, requester_email, purpose, preferred_start_at, encoded_by)
            VALUES ($1, 'in_person', 'Walk In', $2, 'x', $3, $4)`,
            [`REQ-9999-${Math.random().toString(36).slice(2, 8).toUpperCase()}`, first.email, fromManila(first.date, first.startTime), admin.id],
        )
        expect((await post(makeApp(), first)).status).toBe(201)
    })

    it('two identical submissions at the same moment: exactly one is saved', async () => {
        const app = makeApp()
        const first = body()
        const [a, b] = await Promise.all([post(app, first), post(app, first)])
        expect([a.status, b.status].sort()).toEqual([201, 409])
        expect(await rowsFor(first.email)).toHaveLength(1)
    })

    it('a submission that arrives while an identical one is still being saved WAITS for it, then is refused', async () => {
      // Deterministic version of the race: a second connection is "in the middle of saving" the same request.
        const first = body()
        const lockKey = submissionLockKey({ email: first.email.toLowerCase(), phoneDigits: '', startAt: fromManila(first.date, first.startTime) })
        const other = await pool.connect()
        try {
            await other.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey])

            let finished = false
            const pending = post(makeApp(), first).then((res) => {
            finished = true
            return res
            })
            await new Promise((resolve) => setTimeout(resolve, 500))
            expect(finished).toBe(false) // waiting for the other save, not racing past it

            // the other save finishes: its row is now committed
            await other.query(
            `INSERT INTO appointment_requests (reference_number, source, requester_name, requester_email, purpose, preferred_start_at)
            VALUES ($1, 'online', 'First One', $2, 'x', $3)`,
            [`REQ-9999-${Math.random().toString(36).slice(2, 8).toUpperCase()}`, first.email, fromManila(first.date, first.startTime)],
            )
            await other.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey])

            const res = await pending
            expect(res.status).toBe(409)
            expect(await rowsFor(first.email)).toHaveLength(1) // only the one the "other save" wrote
        } finally {
            other.release()
        }
    })
})

describe('timeMayBeUnavailable (a hint, never a refusal)', () => {
    const appointmentOn = (date, from, to, status = 'confirmed') =>
        createAppointmentRow(pool, { start: `${date}T${from}:00+08:00`, end: `${date}T${to}:00+08:00`, userId: admin.id, status })

    it('is true when a confirmed appointment overlaps, and the request is still accepted', async () => {
        const date = TUESDAY()
        await appointmentOn(date, '10:00', '11:00')
        const res = await post(makeApp(), valid({ date, startTime: '10:30' }))
        expect(res.status).toBe(201)
        expect(res.body.timeMayBeUnavailable).toBe(true)
    })

    it('is false when the times only touch (no buffer), or the appointment is cancelled or elsewhere', async () => {
        const date = TUESDAY()
        await appointmentOn(date, '10:00', '11:00')
        await appointmentOn(date, '13:00', '14:00', 'cancelled')
        const app = makeApp()
        expect((await post(app, valid({ date, startTime: '11:00' }))).body.timeMayBeUnavailable).toBe(false)
        expect((await post(app, valid({ date, startTime: '13:00' }))).body.timeMayBeUnavailable).toBe(false)
        expect((await post(app, valid({ date: addDays(date, 1) > date ? nextWeekday(4) : date, startTime: '10:00' }))).body.timeMayBeUnavailable).toBe(false)
    })

    it('counts the buffer on both sides', async () => {
        await resetSettings(pool, { bufferMinutes: 15 })
        const date = TUESDAY()
        await appointmentOn(date, '10:00', '11:00')
        const app = makeApp()
        // appointment 10:00-11:00, buffer 15: the gap between appointments must be at least 15 minutes
        expect((await post(app, valid({ date, startTime: '11:00' }))).body.timeMayBeUnavailable).toBe(true) // gap 0 after
        expect((await post(app, valid({ date, startTime: '11:15' }))).body.timeMayBeUnavailable).toBe(false) // gap exactly 15 after: allowed
        expect((await post(app, valid({ date, startTime: '09:00' }))).body.timeMayBeUnavailable).toBe(true) // ends 10:00: gap 0 before
        expect((await post(app, valid({ date, startTime: '08:45' }))).body.timeMayBeUnavailable).toBe(false) // ends 09:45: gap exactly 15 before: allowed
    })
})

describe('reference numbers', () => {
    it('each request gets a different number in the public format, matching the saved row', async () => {
        const app = makeApp()
        const seen = new Set()
        for (let i = 0; i < 5; i += 1) {
            const res = await post(app, valid())
            expect(res.body.referenceNumber).toMatch(REFERENCE_PATTERN)
            seen.add(res.body.referenceNumber)
        }
        expect(seen.size).toBe(5)
    })

    it('draws again when the number is already taken', async () => {
        const [taken, free] = [uniqueRef(), uniqueRef()]
        const first = await submitPublicRequest({ pool, values: valid(), ip: '127.0.0.1', generateReference: () => taken })
        expect(first.referenceNumber).toBe(taken)

        const draws = [taken, taken, free] // two clashes, then a free number
        const second = await submitPublicRequest({ pool, values: valid(), ip: '127.0.0.1', generateReference: () => draws.shift() })
        expect(second.referenceNumber).toBe(free)
        expect(draws).toEqual([])
    })

    it('gives up cleanly (and saves nothing) if it can never find a free number', async () => {
        const taken = uniqueRef()
        await submitPublicRequest({ pool, values: valid(), ip: '127.0.0.1', generateReference: () => taken })
        const stuck = valid()
        const histories = await countAll('appointment_status_history')
        await expect(submitPublicRequest({ pool, values: stuck, ip: '127.0.0.1', generateReference: () => taken })).rejects.toThrow(/unique reference number/)
        expect(await rowsFor(stuck.email)).toHaveLength(0)
        expect(await countAll('appointment_status_history')).toBe(histories)
    })
})

describe('all or nothing', () => {
    it('saves nothing at all if the audit entry cannot be written', async () => {
        const body = valid()
        await pool.query(`CREATE OR REPLACE FUNCTION test_fail_request_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END; $$ LANGUAGE plpgsql`)
        await pool.query(`CREATE TRIGGER test_fail_request_audit BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.action = 'request.created') EXECUTE FUNCTION test_fail_request_audit()`)
        const histories = await countAll('appointment_status_history')
        const mails = await countAll('email_notifications')
        try {
            const res = await post(makeApp(), body)
            expect(res.status).toBe(500)
            expect(res.body.code).toBe('server_error')
        } finally {
            await pool.query('DROP TRIGGER test_fail_request_audit ON audit_logs')
            await pool.query('DROP FUNCTION test_fail_request_audit()')
        }
        expect(await rowsFor(body.email)).toHaveLength(0)
        expect(await countAll('appointment_status_history')).toBe(histories)
        expect(await countAll('email_notifications')).toBe(mails)
        expect((await post(makeApp(), body)).status).toBe(201) // and the same details work afterwards
    })
})

describe('rate limits', () => {
    it('one IP: 10 requests per 15 minutes, then 429 with the standard body', async () => {
        const app = makeApp()
        for (let i = 0; i < 10; i += 1) expect((await post(app, valid())).status).toBe(201)
        const blocked = await post(app, valid())
        expect(blocked.status).toBe(429)
        expect(blocked.body).toEqual({ status: 429, code: 'too_many_requests', message: 'Too many attempts. Please wait a few minutes and try again.', details: null })
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
    })

    it('one email: 3 per hour (this protects a third person from being flooded with acknowledgements)', async () => {
        const app = makeApp()
        const email = uniqueEmail()
        const statuses = []
        for (const startTime of ['09:00', '10:00', '11:00', '13:00']) statuses.push((await post(app, valid({ email, startTime }))).status)
        expect(statuses).toEqual([201, 201, 201, 429])
        expect((await post(app, valid({ email: uniqueEmail() }))).status).toBe(201) // other addresses are unaffected
    })

    it('refused (invalid) requests count too, and the email is compared ignoring case and spaces', async () => {
        const app = makeApp()
        const email = uniqueEmail()
        const variants = [email, email.toUpperCase(), ` ${email} `]
        for (const variant of variants) expect((await post(app, valid({ email: variant, purpose: '' }))).status).toBe(422)
        expect((await post(app, valid({ email }))).status).toBe(429)
    })

    it('one phone number: 3 per hour, however it is written', async () => {
        const app = makeApp()
        const statuses = []
        const n = uniqueDigits()
        const [a, b, c] = [n.slice(0, 3), n.slice(3, 6), n.slice(6)]
        for (const [phone, startTime] of [[`+63 ${a} ${b} ${c}`, '09:00'], [`+63${a}${b}${c}`, '10:00'], [`(+63) ${a}-${b}-${c}`, '11:00'], [`+63 ${a} ${b} ${c}`, '13:00']]) {
            statuses.push((await post(app, valid({ email: '', phone, startTime }))).status)
        }
        expect(statuses).toEqual([201, 201, 201, 429])
        })
    })
})
