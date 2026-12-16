import { describe, expect, it } from 'vitest'
import { generateReferenceNumber, REFERENCE_PATTERN } from '../src/utils/referenceNumber.js'

describe('generateReferenceNumber', () => {
    it('looks like REQ-<year>-<6 characters> and matches the published pattern', () => {
        for (let i = 0; i < 200; i += 1) expect(generateReferenceNumber()).toMatch(REFERENCE_PATTERN)
    })

    it('never uses look-alike characters (0, 1, I, L, O, U)', () => {
        const codes = Array.from({ length: 300 }, () => generateReferenceNumber().slice(9)).join('')
        expect(codes).not.toMatch(/[01ILOU]/)
        expect(codes).toMatch(/^[2-9A-HJKMNP-TV-Z]+$/)
    })

    it('uses the Manila year, not the UTC year', () => {
        expect(generateReferenceNumber(new Date('2026-12-31T15:59:00Z'))).toMatch(/^REQ-2026-/)
        expect(generateReferenceNumber(new Date('2026-12-31T16:01:00Z'))).toMatch(/^REQ-2027-/) // already 1 January in Manila
    })

    it('draws six times from a 30-character alphabet, and can reach both ends of it', () => {
        const calls = []
        expect(generateReferenceNumber(new Date('2026-06-01T00:00:00Z'), (bound) => (calls.push(bound), 0))).toBe('REQ-2026-222222')
        expect(calls).toEqual([30, 30, 30, 30, 30, 30])
        expect(generateReferenceNumber(new Date('2026-06-01T00:00:00Z'), () => 29)).toBe('REQ-2026-ZZZZZZ')
    })

    it('is random: every position takes many different values (it is not a counter)', () => {
        const codes = Array.from({ length: 300 }, () => generateReferenceNumber().slice(9))
        for (let position = 0; position < 6; position += 1) {
        expect(new Set(codes.map((code) => code[position])).size).toBeGreaterThan(15)
        }
    })

    it('rejects things that are not reference numbers', () => {
        for (const text of ['REQ-2026-0142', 'REQ-2026-ABCDE', 'req-2026-ABCDEF', 'REQ-26-ABCDEF', 'REQ-2026-ABCDE0', 'REQ-2026-ABCDEFG']) {
        expect(REFERENCE_PATTERN.test(text), text).toBe(false)
        }
    })
})
