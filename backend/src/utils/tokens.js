import { createHash, randomBytes } from 'node:crypto'

// 32 random bytes = 256 bits: impossible to guess. Sent to the browser once, in the cookie.
export function generateSessionToken() {
    return randomBytes(32).toString('base64url')
}

// The same kind of token is used for invitation and reset links.
export const generateToken = generateSessionToken

// Only this hash is stored. SHA-256 is enough because the token is already random
// (slow hashes like argon2 are for human-chosen passwords).
export function hashToken(token) {
    return createHash('sha256').update(token).digest('hex')
}
