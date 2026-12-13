import { dayOfWeek, getManilaDateStr, getManilaTimeStr } from './manilaTime.js'

// The office's own rules for WHEN an appointment may happen: working days and hours, closed days,
// holidays and unavailable periods. Pure: it only needs the settings. Used when saving settings (to find
// appointments that no longer fit) and, in later features, by the public form and by approval, so every
// way of booking follows the same rules. Same logic and codes as the frontend's officeRules.js.
//
// start / end: Dates or ISO strings.  settings: the object returned by the settings API.
// Returns null if the time is allowed, or { code, ... }:
//   closed_day          the office does not work on that weekday
//   outside_hours       starts before opening, ends after closing, or ends on another day
//   unavailable_day     a holiday or whole-day unavailable period   (period)
//   unavailable_period  overlaps an unavailable period of that day  (period)
export function getOfficeRuleViolation(start, end, settings) {
    const date = getManilaDateStr(start)
    const rule = settings.workingHours.find((hours) => hours.daysOfWeek.includes(dayOfWeek(date)))
    if (!rule || !rule.start) return { code: 'closed_day' }

    const startTime = getManilaTimeStr(start)
    const endTime = getManilaTimeStr(end)
    // 'HH:mm' strings compare correctly as text.
    if (startTime < rule.start || endTime > rule.end || getManilaDateStr(end) !== date) {
        return { code: 'outside_hours', rule }
    }

    for (const period of settings.unavailable) {
        if (period.date !== date) continue
        if (!period.start) return { code: 'unavailable_day', period }
        if (startTime < period.end && endTime > period.start) return { code: 'unavailable_period', period }
    }
    return null
}
