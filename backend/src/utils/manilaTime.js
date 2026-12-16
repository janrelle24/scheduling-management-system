// All office dates and times are Asia/Manila, whatever the server's own timezone is.
// PostgreSQL TIMESTAMPTZ values arrive as JavaScript Dates (an exact instant); these helpers turn an
// instant into the Manila calendar date / clock time, and into the '+08:00' text the frontend uses.
export const TIMEZONE = 'Asia/Manila'

// Manila is UTC+8 all year: the Philippines has no daylight saving time.
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000

const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23', // 00-23 (never "24")   
})

function parts(input) {
    const date = input instanceof Date ? input : new Date(input)
    if (Number.isNaN(date.getTime())) throw new TypeError('Invalid date')
    const get = {}
    for (const { type, value } of formatter.formatToParts(date)) get[type] = value
    return get
}

// '2026-10-26': the calendar date in Manila
export function getManilaDateStr(input) {
    const p = parts(input)
    return `${p.year}-${p.month}-${p.day}`
}

// '09:30': 24-hour clock time in Manila
export function getManilaTimeStr(input) {
    const p = parts(input)
    return `${p.hour}:${p.minute}`
}

// 0 = Sunday ... 6 = Saturday, for a 'YYYY-MM-DD' date
export function dayOfWeek(dateStr) {
    const [year, month, day] = dateStr.split('-').map(Number)
    return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

// A Date as '2026-10-27T09:30:00+08:00': how every timestamp leaves the API.
// (JSON.stringify would give UTC text such as '...01:30:00.000Z', which the frontend does not expect.)
export function toManilaIso(date) {
    const shifted = new Date(date.getTime() + MANILA_OFFSET_MS)
    return `${shifted.toISOString().slice(0, 19)}+08:00`
}

export const plusMinutes = (date, minutes) => new Date(date.getTime() + minutes * 60_000)

// 'YYYY-MM-DD' + 'HH:mm' typed by a person in the office's timezone -> the exact instant (a Date).
export const fromManila = (dateStr, timeStr) => new Date(`${dateStr}T${timeStr}:00+08:00`)

// '08:00' -> '8:00 AM' (for messages shown to people)
export function formatClock(timeStr) {
    const [hour, minute] = timeStr.split(':').map(Number)
    return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}