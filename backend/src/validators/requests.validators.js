import { z } from 'zod'
import { formatClock, fromManila } from '../utils/manilaTime.js'
import { getManilaDateStr } from '../utils/manilaTime.js'
import { isValidDateString } from './settings.validators.js'

// The public request form's rules, ported from the frontend's validateRequestForm so the server gives the same messages
// and field names. The browser's copy only saves a round trip: THIS is the check that counts.
export const REQUEST_LIMITS = { nameMin: 2, nameMax: 150, purposeMax: 500, emailMax: 255, phoneMax: 30 }

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_CHARACTERS = /^[+\d\s\-().]+$/
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

const MESSAGES = {
    fullName: 'Enter your full name.',
    contact: 'Enter a valid email or provide a phone number.',
    purpose: 'Describe the purpose of your appointment.',
}

// ---------------------------------------------------------------------------------------------
// Step 1: the SHAPE (types and sizes). Unknown fields are dropped. email and phone may be empty or null.
// ---------------------------------------------------------------------------------------------
const optionalText = (message) => z.string({ error: message }).max(5000, message).nullable().optional()

export const publicRequestSchema = z.object({
    fullName: z.string({ error: MESSAGES.fullName }).max(5000, `Name must be ${REQUEST_LIMITS.nameMax} characters or fewer.`),
    email: optionalText('Enter a valid email address.'),
    phone: optionalText('Enter a valid phone number.'),
    purpose: z.string({ error: MESSAGES.purpose }).max(20000, `Purpose must be ${REQUEST_LIMITS.purposeMax} characters or fewer.`),
    date: z.string({ error: 'Choose a preferred date.' }).max(50, 'Enter a valid date.'),
    startTime: z.string({ error: 'Choose a preferred start time.' }).max(50, 'Enter a valid time.'),
})

// ---------------------------------------------------------------------------------------------
// Cleaning. Control characters (NUL, escape codes...) are removed: a NUL byte would make PostgreSQL fail, and the rest
// have no place in a name or a purpose. A purpose may keep line breaks and tabs. Then everything is trimmed.
// ---------------------------------------------------------------------------------------------
// eslint-disable-next-line no-control-regex
const CONTROL_ANY = /[\u0000-\u001F\u007F-\u009F]/g
// eslint-disable-next-line no-control-regex
const CONTROL_EXCEPT_LINE_BREAKS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g

export function cleanPublicValues(values) {
    return {
        fullName: values.fullName.replace(CONTROL_ANY, '').trim(),
        email: (values.email ?? '').replace(CONTROL_ANY, '').trim(),
        phone: (values.phone ?? '').replace(CONTROL_ANY, '').trim(),
        purpose: values.purpose.replace(/\r\n?/g, '\n').replace(CONTROL_EXCEPT_LINE_BREAKS, '').trim(),
        date: values.date.trim(),
        startTime: values.startTime.trim(),
    }
}

// ---------------------------------------------------------------------------------------------
// Step 2: the BUSINESS rules, on cleaned values. Returns { field: message }; empty means valid.
// `now` is a Date. Contact rule (PLACEHOLDER policy until the office decides): an email or a phone number.
// ---------------------------------------------------------------------------------------------
export function validatePublicRequest(values, now) {
    const errors = {}

    if (values.fullName.length < REQUEST_LIMITS.nameMin) errors.fullName = MESSAGES.fullName
    else if (values.fullName.length > REQUEST_LIMITS.nameMax) errors.fullName = `Name must be ${REQUEST_LIMITS.nameMax} characters or fewer.`

    const { email, phone } = values
    if (email && (!EMAIL_PATTERN.test(email) || email.length > REQUEST_LIMITS.emailMax)) errors.email = 'Enter a valid email address.'
    if (phone) {
        const digits = phone.replace(/\D/g, '')
        if (!PHONE_CHARACTERS.test(phone) || phone.length > REQUEST_LIMITS.phoneMax || digits.length < 7 || digits.length > 15) {
        errors.phone = 'Enter a valid phone number.'
        }
    }
    if (!email && !phone) errors.email = MESSAGES.contact

    if (!values.purpose) errors.purpose = MESSAGES.purpose
    else if (values.purpose.length > REQUEST_LIMITS.purposeMax) errors.purpose = `Purpose must be ${REQUEST_LIMITS.purposeMax} characters or fewer.`

    const today = getManilaDateStr(now)
    if (!values.date) errors.date = 'Choose a preferred date.'
    else if (!isValidDateString(values.date)) errors.date = 'Enter a valid date.'
    else if (values.date < today) errors.date = 'Choose a date that is not in the past.'

    if (!values.startTime) errors.startTime = 'Choose a preferred start time.'
    else if (!TIME_PATTERN.test(values.startTime)) errors.startTime = 'Enter a valid time.'
    else if (values.date && !errors.date && fromManila(values.date, values.startTime) <= now) {
        errors.startTime = 'Choose a time that has not passed.'
    }
    return errors
}

// The office's own rules, as a message for the requester. The messages are deliberately GENERIC: they must not reveal
// WHY the office is unavailable (a holiday, a meeting...). `violation` comes from getOfficeRuleViolation.
export function describeOfficeViolation(violation) {
    switch (violation.code) {
        case 'closed_day':
        return { date: 'The office is closed on that day. Please choose a working day.' }
        case 'outside_hours':
        return { startTime: `Choose a time within office hours (${formatClock(violation.rule.start)}–${formatClock(violation.rule.end)}).` }
        case 'unavailable_day':
        return { date: 'The office is unavailable on that day. Please choose another date.' }
        default: // unavailable_period
        return { startTime: 'The office is unavailable at that time. Please choose another time.' }
    }
}

