import { describe, expect, it } from 'vitest'
import { dayOfWeek, formatClock, fromManila, getManilaDateStr, getManilaTimeStr, plusMinutes, toManilaIso } from '../src/utils/manilaTime.js'

describe('Manila time helpers', () => {
    it('converts an instant to the Manila calendar date and clock time', () => {
        expect(getManilaDateStr('2026-10-26T01:30:00Z')).toBe('2026-10-26')
        expect(getManilaTimeStr('2026-10-26T01:30:00Z')).toBe('09:30')
    })

    it('crosses midnight correctly: 00:30 Manila is still the PREVIOUS day in UTC', () => {
        const instant = '2026-10-26T16:30:00Z' // Tuesday 27 Oct, 00:30 in Manila
        expect(getManilaDateStr(instant)).toBe('2026-10-27')
        expect(getManilaTimeStr(instant)).toBe('00:30')
    })

    it('shows midnight as 00:00, never 24:00', () => {
        expect(getManilaTimeStr('2026-10-26T16:00:00Z')).toBe('00:00')
        expect(getManilaDateStr('2026-10-26T15:59:00Z')).toBe('2026-10-26')
        expect(getManilaTimeStr('2026-10-26T15:59:00Z')).toBe('23:59')
    })

    it('accepts Dates, UTC text and offset text for the same instant', () => {
        const results = [new Date('2026-12-31T16:00:00Z'), '2026-12-31T16:00:00Z', '2027-01-01T00:00:00+08:00'].map(
        (value) => `${getManilaDateStr(value)} ${getManilaTimeStr(value)}`,
        )
        expect(new Set(results)).toEqual(new Set(['2027-01-01 00:00']))
    })

    it('rejects an invalid date', () => {
        expect(() => getManilaDateStr('not a date')).toThrow('Invalid date')
    })

    it('dayOfWeek: 0 = Sunday ... 6 = Saturday', () => {
        expect(dayOfWeek('2026-10-25')).toBe(0)
        expect(dayOfWeek('2026-10-26')).toBe(1)
        expect(dayOfWeek('2026-10-31')).toBe(6)
        expect(dayOfWeek('2028-02-29')).toBe(2) // leap day
    })

    it('toManilaIso writes the +08:00 text the frontend expects (no milliseconds, no "Z")', () => {
        expect(toManilaIso(new Date('2026-10-27T01:30:15.789Z'))).toBe('2026-10-27T09:30:15+08:00')
        expect(toManilaIso(new Date('2026-10-26T16:30:00Z'))).toBe('2026-10-27T00:30:00+08:00')
    })

    it('toManilaIso and the Intl-based helpers agree on 3,000 different instants', () => {
        const start = Date.UTC(2020, 0, 1)
        for (let i = 0; i < 3000; i += 1) {
        const date = new Date(start + i * 7_919_000) // ~2.2 hours apart, odd step to hit all minutes
        const iso = toManilaIso(date)
        expect(iso.slice(0, 10)).toBe(getManilaDateStr(date))
        expect(iso.slice(11, 16)).toBe(getManilaTimeStr(date))
        expect(new Date(iso).getTime()).toBe(Math.floor(date.getTime() / 1000) * 1000) // same instant
        }
    })

    it('plusMinutes adds exact minutes', () => {
        expect(plusMinutes(new Date('2026-10-26T01:00:00Z'), 90).toISOString()).toBe('2026-10-26T02:30:00.000Z')
    })

    it('fromManila turns what a person typed in Manila into the exact instant', () => {
        expect(fromManila('2026-10-27', '09:30').toISOString()).toBe('2026-10-27T01:30:00.000Z')
        expect(fromManila('2026-10-27', '00:30').toISOString()).toBe('2026-10-26T16:30:00.000Z') // the previous day in UTC
        expect(getManilaDateStr(fromManila('2026-10-27', '00:30'))).toBe('2026-10-27') // and back again
    })
    
    it('formatClock writes 12-hour times for messages', () => {
        expect(formatClock('08:00')).toBe('8:00 AM')
        expect(formatClock('17:00')).toBe('5:00 PM')
        expect(formatClock('00:15')).toBe('12:15 AM')
        expect(formatClock('12:30')).toBe('12:30 PM')
        expect(formatClock('23:45')).toBe('11:45 PM')
    })
})
