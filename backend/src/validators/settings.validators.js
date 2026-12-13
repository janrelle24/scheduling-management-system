import { z } from 'zod'

// The rules for the Scheduling Settings screen, ported from the frontend's settingsValidators.js so
// that the server gives EXACTLY the same messages and field paths ('workingHours.0.end',
// 'unavailable.2.label', ...). The numeric limits are PROPOSALS until the office approves its policy.
// (The browser's copy is only a convenience; THIS is the check that counts.)
export const SETTINGS_LIMITS = {
    durationMin: 15,
    durationMax: 480,
    bufferMax: 240,
    retentionMin: 1,
    retentionMax: 120,
    labelMax: 100,
    maxUnavailableEntries: 500,
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
const hasText = (value) => typeof value === 'string' && value.trim() !== ''

// "45" or 45 -> 45. Anything else (empty, "4.5", "-3", "abc") -> NaN.
export function toWholeNumber(value) {
    if (typeof value === 'number') return Number.isInteger(value) ? value : NaN
    return /^\d+$/.test((value ?? '').toString().trim()) ? Number(value.trim()) : NaN
}

// True for a real calendar date such as '2026-10-26' (not '2026-02-30' or 'banana').
export function isValidDateString(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false
    const [year, month, day] = value.split('-').map(Number)
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
    return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth
}

// ---------------------------------------------------------------------------------------------
// Step 1: the SHAPE of the request body (types only). Anything that is not what the business rules
// below expect is rejected here, so those rules never meet a surprise (an array where a string
// should be, a null entry...). Unknown fields are dropped. Row labels and day groups of the working
// hours are intentionally NOT read: they always come from the stored settings.
// ---------------------------------------------------------------------------------------------
const wholeNumberField = (message) => z.union([z.number(), z.string().max(20)], { error: message })
const optionalTime = z.string().max(20).nullable().optional()

export const settingsBodySchema = z.object({
    workingHours: z
        .array(z.object({ start: optionalTime, end: optionalTime }), { error: 'The working-hours rows do not match.' })
        .max(7, 'The working-hours rows do not match.'),
    defaultDurationMinutes: wholeNumberField(
        `Enter a whole number of minutes from ${SETTINGS_LIMITS.durationMin} to ${SETTINGS_LIMITS.durationMax}.`,
    ),
    bufferMinutes: wholeNumberField(`Enter a whole number of minutes from 0 to ${SETTINGS_LIMITS.bufferMax}.`),
    requireReasonOnRejectCancel: z.boolean({ error: 'Choose yes or no.' }),
    emailOnDecision: z.boolean({ error: 'Choose yes or no.' }),
    sendAcknowledgement: z.boolean({ error: 'Choose yes or no.' }),
    retentionMonths: wholeNumberField(
        `Enter a whole number of months from ${SETTINGS_LIMITS.retentionMin} to ${SETTINGS_LIMITS.retentionMax}.`,
    ),
    unavailable: z
        .array(
        z.object({
            id: z.string({ error: 'Invalid entry.' }).min(1, 'Invalid entry.').max(100, 'Invalid entry.'),
            label: z.string({ error: 'Enter a label.' }).max(1000, `Use ${SETTINGS_LIMITS.labelMax} characters or fewer.`),
            date: z.string({ error: 'Choose a date.' }).max(20, 'Enter a valid date.'),
            start: optionalTime,
            end: optionalTime,
        }),
        { error: 'The unavailable periods are not valid.' },
    )
    .max(SETTINGS_LIMITS.maxUnavailableEntries, `Use ${SETTINGS_LIMITS.maxUnavailableEntries} entries or fewer.`),
})

// ---------------------------------------------------------------------------------------------
// Step 2: the BUSINESS rules (need today's date and the ids that already exist).
// ---------------------------------------------------------------------------------------------

// Times of one entry: both or neither, valid, 15-minute steps, end after start.
// `prefix` is where the error goes, e.g. 'workingHours.0' or 'unavailable.2'.
function checkTimes(start, end, prefix, errors, { required }) {
    const startGiven = hasText(start)
    const endGiven = hasText(end)
    if (!startGiven && !endGiven) return
    if (startGiven !== endGiven) {
        errors[`${prefix}.${startGiven ? 'end' : 'start'}`] = required
        ? 'Enter both times, or mark the day as closed.'
        : 'Enter both times, or leave both empty for the whole day.'
        return
    }
    if (!TIME_PATTERN.test(start)) errors[`${prefix}.start`] = 'Enter a valid time.'
    else if (toMinutes(start) % 15 !== 0) errors[`${prefix}.start`] = 'Use 15-minute steps.'
    if (!TIME_PATTERN.test(end)) errors[`${prefix}.end`] = 'Enter a valid time.'
    else if (toMinutes(end) % 15 !== 0) errors[`${prefix}.end`] = 'Use 15-minute steps.'
    if (!errors[`${prefix}.start`] && !errors[`${prefix}.end`] && toMinutes(end) <= toMinutes(start)) {
        errors[`${prefix}.end`] = 'The end time must be after the start time.'
    }
}

// One holiday / unavailable period. `isNew` entries cannot be in the past (existing ones stay until removed).
export function validateUnavailableEntry(entry, { today, isNew = true, prefix = '' }) {
    const errors = {}
    const key = (field) => (prefix ? `${prefix}.${field}` : field)
    const label = (entry.label ?? '').trim()
    if (!label) errors[key('label')] = 'Enter a label.'
    else if (label.length > SETTINGS_LIMITS.labelMax) errors[key('label')] = `Use ${SETTINGS_LIMITS.labelMax} characters or fewer.`

    if (!entry.date) errors[key('date')] = 'Choose a date.'
    else if (!isValidDateString(entry.date)) errors[key('date')] = 'Enter a valid date.'
    else if (isNew && entry.date < today) errors[key('date')] = 'Choose a date that is not in the past.'

    const times = {}
    checkTimes(entry.start, entry.end, 'x', times, { required: false })
    if (times['x.start']) errors[key('start')] = times['x.start']
    if (times['x.end']) errors[key('end')] = times['x.end']
    return errors
}

// The whole page. Errors are keyed by path: 'defaultDurationMinutes', 'workingHours.0.end',
// 'workingHours' (not a single open day), 'unavailable.1.label' ...
//   today:    'YYYY-MM-DD' (Manila)
//   knownIds: ids of entries that already exist (they may be in the past)
export function validateSettings(draft, { today, knownIds = new Set() }) {
    const errors = {}

    draft.workingHours.forEach((group, index) => {
        checkTimes(group.start, group.end, `workingHours.${index}`, errors, { required: true })
    })
    if (!draft.workingHours.some((group) => hasText(group.start) && hasText(group.end))) {
        errors.workingHours = 'The office must be open at least one day a week.'
    }

    const duration = toWholeNumber(draft.defaultDurationMinutes)
    if (!(duration >= SETTINGS_LIMITS.durationMin && duration <= SETTINGS_LIMITS.durationMax)) {
        errors.defaultDurationMinutes = `Enter a whole number of minutes from ${SETTINGS_LIMITS.durationMin} to ${SETTINGS_LIMITS.durationMax}.`
    }
    const buffer = toWholeNumber(draft.bufferMinutes)
    if (!(buffer >= 0 && buffer <= SETTINGS_LIMITS.bufferMax)) {
        errors.bufferMinutes = `Enter a whole number of minutes from 0 to ${SETTINGS_LIMITS.bufferMax}.`
    }
    const retention = toWholeNumber(draft.retentionMonths)
    if (!(retention >= SETTINGS_LIMITS.retentionMin && retention <= SETTINGS_LIMITS.retentionMax)) {
        errors.retentionMonths = `Enter a whole number of months from ${SETTINGS_LIMITS.retentionMin} to ${SETTINGS_LIMITS.retentionMax}.`
    }

    const seenIds = new Set()
    draft.unavailable.forEach((entry, index) => {
        Object.assign(errors, validateUnavailableEntry(entry, { today, isNew: !knownIds.has(entry.id), prefix: `unavailable.${index}` }))
        if (seenIds.has(entry.id)) errors[`unavailable.${index}.id`] = 'This entry appears more than once.'
        seenIds.add(entry.id)
    })
    return errors
}

// The draft as it is stored: numbers as numbers, labels trimmed, empty times as null, unavailable
// periods sorted by date and start. (Day groups are added by the service from the stored rows.)
export function normalizeSettings(draft) {
    return {
        workingHours: draft.workingHours.map((group) => ({
        start: hasText(group.start) ? group.start : null,
        end: hasText(group.end) ? group.end : null,
        })),
        defaultDurationMinutes: toWholeNumber(draft.defaultDurationMinutes),
        bufferMinutes: toWholeNumber(draft.bufferMinutes),
        requireReasonOnRejectCancel: draft.requireReasonOnRejectCancel,
        emailOnDecision: draft.emailOnDecision,
        sendAcknowledgement: draft.sendAcknowledgement,
        retentionMonths: toWholeNumber(draft.retentionMonths),
        unavailable: draft.unavailable
        .map((entry) => ({
            id: entry.id,
            label: entry.label.trim(),
            date: entry.date,
            start: hasText(entry.start) ? entry.start : null,
            end: hasText(entry.end) ? entry.end : null,
        }))
        .sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? '').localeCompare(b.start ?? '')),
    }
}
