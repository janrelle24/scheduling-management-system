import { describe, expect, it } from 'vitest'
import { getOfficeRuleViolation } from '../src/utils/officeRules.js'

// 2026-10-26 is a Monday, 2026-10-31 a Saturday, 2026-11-01 a Sunday (Manila dates).
const settings = {
    workingHours: [
        { label: 'Mon–Fri', daysOfWeek: [1, 2, 3, 4, 5], start: '08:00', end: '17:00' },
        { label: 'Sat–Sun', daysOfWeek: [0, 6], start: null, end: null },
    ],
    unavailable: [
        { id: 'a', label: 'Holiday', date: '2026-10-28', start: null, end: null },
        { id: 'b', label: 'Out of office', date: '2026-10-29', start: '13:00', end: '17:00' },
    ],
}
const at = (day, from, to) => getOfficeRuleViolation(`2026-10-${day}T${from}:00+08:00`, `2026-10-${day}T${to}:00+08:00`, settings)

describe('getOfficeRuleViolation', () => {
    it('allows a time inside working hours, including exactly opening to closing', () => {
        expect(at('26', '09:00', '10:00')).toBeNull()
        expect(at('26', '08:00', '17:00')).toBeNull()
    })

    it('closed_day on Saturday and Sunday', () => {
        expect(at('31', '09:00', '10:00')).toMatchObject({ code: 'closed_day' })
        expect(getOfficeRuleViolation('2026-11-01T10:00:00+08:00', '2026-11-01T11:00:00+08:00', settings)).toMatchObject({ code: 'closed_day' })
    })

    it('outside_hours when starting early, ending late, or ending the next day', () => {
        expect(at('26', '07:45', '08:45')).toMatchObject({ code: 'outside_hours' })
        expect(at('26', '16:30', '17:30')).toMatchObject({ code: 'outside_hours' })
        expect(getOfficeRuleViolation('2026-10-26T16:00:00+08:00', '2026-10-27T09:00:00+08:00', settings)).toMatchObject({ code: 'outside_hours' })
    })

    it('unavailable_day for a whole-day holiday', () => {
        expect(at('28', '09:00', '10:00')).toMatchObject({ code: 'unavailable_day', period: { label: 'Holiday' } })
    })

    it('unavailable_period only when the times overlap; touching edges are fine', () => {
        expect(at('29', '12:30', '13:30')).toMatchObject({ code: 'unavailable_period' })
        expect(at('29', '14:00', '15:00')).toMatchObject({ code: 'unavailable_period' })
        expect(at('29', '12:00', '13:00')).toBeNull() // ends exactly when the period starts
        expect(at('29', '09:00', '10:00')).toBeNull()
    })

    it('uses the MANILA date, not the UTC date', () => {
        // Mon 26 Oct 23:30 UTC is Tue 27 Oct 07:30 in Manila: before opening, not "Monday 23:30".
        expect(getOfficeRuleViolation(new Date('2026-10-26T23:30:00Z'), new Date('2026-10-27T00:30:00Z'), settings)).toMatchObject({
        code: 'outside_hours',
        })
        // Fri 30 Oct 17:00 UTC is Sat 31 Oct 01:00 in Manila: a closed day.
        expect(getOfficeRuleViolation(new Date('2026-10-30T17:00:00Z'), new Date('2026-10-30T18:00:00Z'), settings)).toMatchObject({
        code: 'closed_day',
        })
    })

    it('accepts Date objects as well as text', () => {
        expect(getOfficeRuleViolation(new Date('2026-10-26T02:00:00Z'), new Date('2026-10-26T03:00:00Z'), settings)).toBeNull() // 10:00-11:00 Manila
    })
})
