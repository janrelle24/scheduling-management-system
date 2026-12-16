import { randomInt } from 'node:crypto'
import { getManilaDateStr } from './manilaTime.js'

// Public reference numbers look like REQ-2026-K7M4Q9: the year (Manila) and six random characters.
//  - Random, not a counter: they cannot be guessed and they do not reveal how many requests the office has.
//  - The alphabet leaves out look-alikes (0/O, 1/I/L, U), so it can be read aloud or copied from paper.
//  - 30 characters ^ 6 = about 729 million combinations. Plenty for uniqueness (the database's unique index is the final
//    guard and a collision is simply retried), but it is NOT a secret: a reference number must never be the only thing
//    that protects private information.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
const LENGTH = 6

export const REFERENCE_PATTERN = /^REQ-\d{4}-[2-9A-HJKMNP-TV-Z]{6}$/

// `random` can be replaced in tests; the default is the cryptographic generator.
export function generateReferenceNumber(now = new Date(), random = randomInt) {
    const year = getManilaDateStr(now).slice(0, 4)
    let code = ''
    for (let i = 0; i < LENGTH; i += 1) code += ALPHABET[random(ALPHABET.length)]
    return `REQ-${year}-${code}`
}
