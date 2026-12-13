import { randomUUID } from 'node:crypto'
import { withTransaction } from '../db/transaction.js'
import { findUpcomingConfirmed } from '../repositories/appointments.repository.js'
import { insertAuditLog } from '../repositories/audit.repository.js'
import { getSchedulingRow, saveSchedulingRow } from '../repositories/settings.repository.js'
import { validateSettings, normalizeSettings } from '../validators/settings.validators.js'
import { ApiError } from '../utils/ApiError.js'
import { getManilaDateStr, plusMinutes, TIMEZONE, toManilaIso } from '../utils/manilaTime.js'
import { getOfficeRuleViolation } from '../utils/officeRules.js'

// The stored JSON -> the object the API (and the frontend) uses. `timezone` is a constant of the system,
// not a setting. `version` is sent as text; administrators send it back as If-Match when they save.
export function toApiSettings(stored) {
    return {
        timezone: TIMEZONE,
        workingHours: stored.workingHours.map(({ label, daysOfWeek, start, end }) => ({ label, daysOfWeek, start, end })),
        defaultDurationMinutes: stored.defaultDurationMinutes,
        bufferMinutes: stored.bufferMinutes,
        requireReasonOnRejectCancel: stored.requireReasonOnRejectCancel,
        emailOnDecision: stored.emailOnDecision,
        sendAcknowledgement: stored.sendAcknowledgement,
        retentionMonths: stored.retentionMonths,
        unavailable: stored.unavailable.map(({ id, label, date, start, end }) => ({ id, label, date, start, end })),
        policyStatus: stored.policyStatus,
        version: String(stored.version),
    }
}

async function loadStored(db, options) {
    const row = await getSchedulingRow(db, options)
    // The migration creates this row. If it is missing, the database was not migrated: a setup problem.
    if (!row) throw new Error("The 'scheduling' settings row is missing. Run `npm run migrate`.")
    return row.value
}

// GET /admin/scheduling-settings
export async function getSettings(pool) {
    return toApiSettings(await loadStored(pool))
}

// GET /scheduling-policy: the two values every signed-in staff member needs. The full settings need
// settings.manage, so this small view is separate.
export async function getPolicy(pool) {
    const stored = await loadStored(pool)
    return { requireReason: stored.requireReasonOnRejectCancel, defaultDurationMinutes: stored.defaultDurationMinutes }
}

// If-Match: "3"  (quotes optional)  ->  3
function parseVersion(header) {
    const match = /^\s*(?:W\/)?"?(\d{1,9})"?\s*$/.exec(header ?? '')
    if (!match) {
        throw new ApiError(400, 'version_required', 'Reload the settings and try again.')
    }
    return Number(match[1])
}

const hoursText = (group) => (group.start ? `${group.start}–${group.end}` : 'Closed')
const SCALARS = [
    ['defaultDurationMinutes', 'Default duration (minutes)'],
    ['bufferMinutes', 'Buffer between appointments (minutes)'],
    ['requireReasonOnRejectCancel', 'Require a reason for reject and cancel'],
    ['emailOnDecision', 'Email requesters about decisions'],
    ['sendAcknowledgement', 'Send an acknowledgement'],
    ['retentionMonths', 'Record retention (months)'],
]

// What changed, for the audit entry: setting name, from, to. Never anything secret.
function describeChanges(before, after) {
    const changes = []
    after.workingHours.forEach((group, index) => {
        if (hoursText(group) !== hoursText(before.workingHours[index])) {
        changes.push({ setting: `Working hours: ${group.label}`, from: hoursText(before.workingHours[index]), to: hoursText(group) })
        }
    })
    for (const [key, setting] of SCALARS) {
        if (before[key] !== after[key]) changes.push({ setting, from: before[key], to: after[key] })
    }
    const beforeIds = new Set(before.unavailable.map((entry) => entry.id))
    const afterIds = new Set(after.unavailable.map((entry) => entry.id))
    const added = after.unavailable.filter((entry) => !beforeIds.has(entry.id)).map((entry) => entry.label)
    const removed = before.unavailable.filter((entry) => !afterIds.has(entry.id)).map((entry) => entry.label)
    const edited = after.unavailable.some((entry) => {
        const old = before.unavailable.find((row) => row.id === entry.id)
        return old && JSON.stringify(old) !== JSON.stringify(entry)
    })
    return { changes, added, removed, edited }
}

// Upcoming confirmed appointments that break the rules AS THEY NOW ARE. They are reported, never
// cancelled: staff reschedule them. Two kinds of problem: outside the hours / in an unavailable period,
// and closer to the previous appointment than the buffer allows.
async function findAffectedAppointments(db, settings) {
    const upcoming = await findUpcomingConfirmed(db) // ordered by start time
    const affected = new Map()
    const record = (appointment, reason) =>
        affected.set(appointment.id, {
        id: appointment.id,
        requestId: appointment.request_id,
        referenceNumber: appointment.reference_number,
        startAt: toManilaIso(appointment.start_at),
        endAt: toManilaIso(appointment.end_at),
        reason,
        })

    upcoming.forEach((appointment, index) => {
        const violation = getOfficeRuleViolation(appointment.start_at, appointment.end_at, settings)
        if (violation) {
        record(appointment, violation.code)
        return
        }
        const previous = upcoming[index - 1]
        if (previous && appointment.start_at < plusMinutes(previous.end_at, settings.bufferMinutes)) {
        record(appointment, 'buffer')
        }
    })
    return [...affected.values()]
}

const validationFailed = (fieldErrors) =>
    new ApiError(422, 'validation_failed', 'Please correct the highlighted fields.', { fieldErrors })

// PATCH /admin/scheduling-settings: the whole page in one save.
// Everything happens in ONE transaction: lock the row, check the rules, compare versions, save, write the audit
// entry. If anything fails, nothing is saved. `values` has already passed the shape check (settingsBodySchema).
export async function updateSettings({ pool, actor, values, ifMatch, ip }) {
    const expectedVersion = parseVersion(ifMatch)

    return withTransaction(pool, async (client) => {
        const stored = await loadStored(client, { forUpdate: true }) // the lock makes simultaneous saves take turns
        const current = toApiSettings(stored)

        if (values.workingHours.length !== stored.workingHours.length) {
        throw validationFailed({ workingHours: 'The working-hours rows do not match.' })
        }
        const knownIds = new Set(stored.unavailable.map((entry) => entry.id))
        const fieldErrors = validateSettings(values, { today: getManilaDateStr(new Date()), knownIds })
        if (Object.keys(fieldErrors).length > 0) throw validationFailed(fieldErrors)

        const normalized = normalizeSettings(values)
        const nextStored = {
        version: stored.version + 1,
        policyStatus: stored.policyStatus, // never changed by a request
        // Only start and end are taken from the request: the label and days stay as stored.
        workingHours: stored.workingHours.map((group, index) => ({ ...group, ...normalized.workingHours[index] })),
        defaultDurationMinutes: normalized.defaultDurationMinutes,
        bufferMinutes: normalized.bufferMinutes,
        requireReasonOnRejectCancel: normalized.requireReasonOnRejectCancel,
        emailOnDecision: normalized.emailOnDecision,
        sendAcknowledgement: normalized.sendAcknowledgement,
        retentionMonths: normalized.retentionMonths,
        // New entries (an id the server does not know) get a real id.
        unavailable: normalized.unavailable.map((entry) => (knownIds.has(entry.id) ? entry : { ...entry, id: randomUUID() })),
    }
    const next = toApiSettings(nextStored)

    const { changes, added, removed, edited } = describeChanges(current, next)
    if (changes.length === 0 && added.length === 0 && removed.length === 0 && !edited) {
      return { settings: current, changed: false, affectedAppointments: [] } // nothing to save, nothing to audit
    }

    // Only now does the version matter: someone else saved after this person loaded the page.
    if (expectedVersion !== stored.version) {
        throw new ApiError(409, 'settings_changed', 'These settings were changed by someone else. Reload the page to see the latest version.')
    }

    await saveSchedulingRow(client, { value: nextStored, userId: actor.id })
    await insertAuditLog(client, {
        userId: actor.id,
        action: 'settings.changed',
        entityType: 'settings',
        entityId: null,
        details: { changes, added, removed, ...(edited ? { editedPeriods: true } : {}) },
        ipAddress: ip,
        })
        return { settings: next, changed: true, affectedAppointments: await findAffectedAppointments(client, next) }
    })
}
