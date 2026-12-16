import { withTransaction } from '../db/transaction.js'
import { existsConfirmedOverlapping } from '../repositories/appointments.repository.js'
import { acquireSubmissionLock, findLikelyDuplicate, submissionLockKey } from '../repositories/requests.repository.js'
import { ApiError } from '../utils/ApiError.js'
import { fromManila, plusMinutes, toManilaIso } from '../utils/manilaTime.js'
import { getOfficeRuleViolation } from '../utils/officeRules.js'
import { cleanPublicValues, describeOfficeViolation, validatePublicRequest } from '../validators/requests.validators.js'
import { createPendingRequest } from './requestIntake.service.js'
import { getSettings } from './settings.service.js'

export const DUPLICATE_WINDOW_MINUTES = 10

// POST /public/appointment-requests: a member of the public asks for an appointment.
// `values` has passed the shape check (publicRequestSchema). `now` and `generateReference` are replaceable in tests.
export async function submitPublicRequest({ pool, values, ip, now = new Date(), generateReference }) {
    const settings = await getSettings(pool) // the real, current office rules and duration
    const cleaned = cleanPublicValues(values)

    const fieldErrors = validatePublicRequest(cleaned, now)
    const startAt = !fieldErrors.date && !fieldErrors.startTime ? fromManila(cleaned.date, cleaned.startTime) : null
    const endAt = startAt && plusMinutes(startAt, settings.defaultDurationMinutes)
    if (startAt) {
        const violation = getOfficeRuleViolation(startAt, endAt, settings)
        if (violation) Object.assign(fieldErrors, describeOfficeViolation(violation))
    }
    if (Object.keys(fieldErrors).length > 0) {
        throw new ApiError(422, 'validation_failed', 'Please correct the highlighted fields.', { fieldErrors })
    }

    const email = cleaned.email.toLowerCase()
    const phoneDigits = cleaned.phone.replace(/\D/g, '')

    const result = await withTransaction(pool, async (client) => {
        // Identical submissions take turns here, so the second one SEES the first and is refused as a duplicate.
        await acquireSubmissionLock(client, submissionLockKey({ email, phoneDigits, startAt }))
        if (await findLikelyDuplicate(client, { email, phoneDigits, startAt, windowMinutes: DUPLICATE_WINDOW_MINUTES })) {
        throw new ApiError(409, 'duplicate_submission', 'A request with these details was just received.')
        }

        const created = await createPendingRequest(client, {
        source: 'online',
        values: { name: cleaned.fullName, email: cleaned.email, phone: cleaned.phone, purpose: cleaned.purpose },
        startAt,
        endAt,
        settings,
        ip,
        now,
        generateReference,
        })
        // Not a block: only a hint for the requester that the time may already be taken.
        const timeMayBeUnavailable = await existsConfirmedOverlapping(client, startAt, endAt, settings.bufferMinutes)
        return { ...created, timeMayBeUnavailable }
    })

    // What the confirmation page needs. Never internal ids.
    return {
        referenceNumber: result.referenceNumber,
        status: 'pending',
        preferredStartAt: toManilaIso(startAt),
        preferredEndAt: toManilaIso(endAt),
        requesterEmail: cleaned.email || null,
        acknowledgement: result.acknowledgement,
        timeMayBeUnavailable: result.timeMayBeUnavailable,
    }
}
