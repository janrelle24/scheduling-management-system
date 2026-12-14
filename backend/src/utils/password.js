import { randomBytes } from 'node:crypto'
import argon2 from 'argon2'

// Same limits as the frontend's password rule (proposal: 12 to 128 characters, no composition rules).
export const PASSWORD_LIMITS = { min: 12, max: 128 }

// The rule for a NEW password (same text as the frontend's validateNewPassword). Returns an error message, or undefined.
export function validateNewPassword(password) {
    if (typeof password !== 'string' || password.length < PASSWORD_LIMITS.min) return `Use at least ${PASSWORD_LIMITS.min} characters.`
    if (password.length > PASSWORD_LIMITS.max) return `Use ${PASSWORD_LIMITS.max} characters or fewer.`
    return undefined
}

// argon2id at the OWASP minimum settings: memory-hard, so guessing at scale is expensive.
const ARGON_OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }

export const hashPassword = (plain) => argon2.hash(plain, ARGON_OPTIONS)

export async function verifyPassword(hash, plain) {
    try {
        return await argon2.verify(hash, plain)
    } catch {
        return false // a malformed stored hash must never crash sign-in
    }
}

// When the account does not exist (or cannot sign in), we still do the same amount of work,
// so the response time does not reveal which emails are registered.
// Created as soon as this file loads (at startup), so even the very first unknown-email
// attempt does the same work as every other.
const dummyHashPromise = hashPassword(randomBytes(16).toString('hex'))
export async function verifyAgainstDummy(plain) {
    await verifyPassword(await dummyHashPromise, plain)
    return false
}
