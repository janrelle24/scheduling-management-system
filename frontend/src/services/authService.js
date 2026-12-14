// REAL (call the backend): sign-in, sign-out, "who am I", and account recovery (forgot password, check the
// link, set a new password: the last one is also how an invited person chooses a first password).
// SIMULATED (mock... functions and issueInvitation, development only): they stay only because the simulated
// accounts and their tests still use them. Nothing in the simulated part is secure.
//
// Mirrors: POST /auth/login, POST /auth/logout, GET /auth/me, POST /auth/forgot-password,
// POST /auth/check-reset-token, POST /auth/reset-password. All of these are PUBLIC endpoints.
import { db } from '../data/store'
import { getNow } from '../utils/clock'
import { plusMinutes, toManilaIso } from '../utils/datetime'
import { validateForgotPassword, validateNewPassword, validateSignIn } from '../utils/validators'
import { ApiError } from './ApiError'
import { nowIso } from './decisions'
import { apiRequest } from './apiClient'
import { mockApi } from './mockApi'

// DEV ONLY: the one fake password every mock account starts with. It is NOT a secret and
// is shown on the sign-in screen in development builds. A password reset replaces it in memory.
export const DEMO_PASSWORD = 'demo-password-2026'

// Development helpers (the demo password hint, the reset link on "Check your email").
// They are switched off in production builds.
export const SHOW_DEV_HELPERS = import.meta.env?.DEV ?? true

const RESET_LINK_MINUTES = 60
const INVITATION_HOURS = 72
const passwordsSetByReset = new Map() // userId -> password chosen through a reset (plain text: mock only)
const resetTokens = new Map() // token -> { userId, expiresAt }
const awaitingPassword = new Set() // invited accounts that have not chosen a password yet: they cannot sign in

const normalizeEmail = (email) => (email ?? '').trim().toLowerCase()
const findActiveUser = (email) =>
    db.users.find((user) => user.isActive && user.email.toLowerCase() === normalizeEmail(email))

function validationError(fieldErrors) {
    return new ApiError(422, 'validation_failed', 'Please correct the highlighted fields.', { fieldErrors })
}

// REAL. POST /auth/login  { email, password } -> { user }   (the same shape as GET /auth/me)
// The server sets the session cookie. Errors: 401 invalid_credentials (the same for an unknown email,
// a wrong password and a deactivated account), 422 validation_failed, 429 too_many_requests.
/*export async function login({ email, password }) {
    console.log('login() called', email)
    try {
        const result = await apiRequest('/auth/login', { method: 'POST', body: { email, password }, public: true })
        console.log('login OK', result)
        return result
    } catch (error) {
        console.log('login FAILED', error.status, error.code, error.message)
        throw error
    }
    //return apiRequest('/auth/login', { method: 'POST', body: { email, password }, public: true })
}*/
export function login({ email, password }) {
    return apiRequest('/auth/login', { method: 'POST', body: { email, password }, public: true })
}

// REAL. POST /auth/logout. Ends the session on the server and clears the cookie.
export function logout() {
    return apiRequest('/auth/logout', { method: 'POST', public: true })
}

// REAL. GET /auth/me -> { user } | 401. Restores the session after a page refresh.
// It is "public" here: a 401 only means "not signed in", not "your session timed out".
// Gives up after 8 seconds so a hung server can never leave the app on a loading screen.
export function getCurrentUser() {
    return apiRequest('/auth/me', { public: true, signal: AbortSignal.timeout(8000) })
}

// SIMULATED sign-in against the mock accounts. No screen uses it any more. It stays only because
// the simulated invitation and reset tests use it to prove "an invited account cannot sign in until
// the person chooses a password". Remove it when accounts move to the real API.
// An unknown email, a wrong password and a deactivated account (UC-07) all give the SAME answer.
export function mockLogin({ email, password }) {
    return mockApi(
        () => {
            const fieldErrors = validateSignIn({ email: email ?? '', password: password ?? '' })
            if (Object.keys(fieldErrors).length > 0) throw validationError(fieldErrors)
    
            const user = findActiveUser(email)
            const expected = user ? (passwordsSetByReset.get(user.id) ?? DEMO_PASSWORD) : null
            if (!user || awaitingPassword.has(user.id) || password !== expected) {
            db.auditLogs.push({
                id: `aud-new-${db.auditLogs.length + 1}`,
                userId: null,
                action: 'auth.login_failed',
                entityType: 'user',
                entityId: null,
                details: { email: normalizeEmail(email).slice(0, 255), result: 'failed' },
                ipAddress: null,
                createdAt: nowIso(),
            })
            throw new ApiError(401, 'invalid_credentials', 'Incorrect email or password. Try again.')
            }
            return {
            user: { id: user.id, fullName: user.fullName, email: user.email, role: user.role, permissions: user.permissions },
            }
        },
        { public: true },
    )
}

// REAL. POST /auth/forgot-password  { email } -> { ok: true }
// The answer is identical whether or not the account exists. Only a real, active account gets a single-use
// link, by email (a newer link replaces an older one). Errors: 422 (malformed email), 429 (too many requests).
export function forgotPassword({ email }) {
    return apiRequest('/auth/forgot-password', { method: 'POST', body: { email }, public: true })
}

// REAL. POST /auth/check-reset-token  { token } -> { valid }. Opening the link: is it still good?
// "Invalid", "expired", "used" and "account deactivated" all look the same, on purpose.
// (POST with the token in the body, not GET with it in the URL: URLs end up in logs.)
export function checkResetToken({ token }) {
    return apiRequest('/auth/check-reset-token', { method: 'POST', body: { token }, public: true })
}

// REAL. POST /auth/reset-password  { token, newPassword } -> { ok: true }
// Errors: 400 invalid_token (unknown, used, expired), 422 (password rule), 429. The link is checked first, so a
// bad link learns nothing about the password rule. Success spends the link and signs the account out everywhere.
export function resetPassword({ token, newPassword }) {
    return apiRequest('/auth/reset-password', { method: 'POST', body: { token, newPassword }, public: true })
}

// POST /auth/forgot-password  { email } -> { ok: true }
// The answer is identical whether or not the account exists. Only a real, active account gets a
// single-use link (a newer link replaces an older one). The real backend emails it.
// In development builds the response also carries the link's token, since no email is sent.
export function mockForgotPassword({ email }) {
    return mockApi(
        () => {
            const fieldErrors = validateForgotPassword({ email: email ?? '' })
            if (Object.keys(fieldErrors).length > 0) throw validationError(fieldErrors)
    
            const user = findActiveUser(email)
            if (!user) return { ok: true }
    
            for (const [token, entry] of resetTokens) if (entry.userId === user.id) resetTokens.delete(token)
            const token = `reset-${globalThis.crypto.randomUUID()}`
            resetTokens.set(token, {
            userId: user.id,
            expiresAt: plusMinutes(toManilaIso(getNow()), RESET_LINK_MINUTES),
            })
            return SHOW_DEV_HELPERS ? { ok: true, devResetToken: token } : { ok: true }
        },
        { public: true },
    )
}

// A token works only if it exists, has not expired, and its account is still active.
// "Invalid" and "expired" look the same on purpose.
function findUsableToken(token) {
    const entry = resetTokens.get(token)
    if (!entry || new Date(entry.expiresAt) <= getNow()) return null
    const user = db.users.find((candidate) => candidate.id === entry.userId && candidate.isActive)
    return user ? entry : null
}


// Opening the reset link: is it still good? -> { valid }
export function mockCheckResetToken({ token }) {
    return mockApi(() => ({ valid: Boolean(token && findUsableToken(token)) }), { public: true })
}

// POST /auth/reset-password  { token, newPassword } -> { ok: true }
// Errors: 400 invalid_token (unknown, used or expired), 422 (password rule).
// The token is checked first, so a bad link learns nothing about the password rule.
// Success spends the token (single use) and every other link of that account.
export function mockResetPassword({ token, newPassword }) {
    return mockApi(
        () => {
            const entry = token ? findUsableToken(token) : null
            if (!entry) throw new ApiError(400, 'invalid_token', 'This reset link is invalid or has expired.')
    
            const passwordError = validateNewPassword(newPassword ?? '')
            if (passwordError) throw validationError({ newPassword: passwordError })
    
            passwordsSetByReset.set(entry.userId, newPassword)
            for (const [other, otherEntry] of resetTokens) if (otherEntry.userId === entry.userId) resetTokens.delete(other)
            return { ok: true }
        },
        { public: true },
    )
}

// Server-side only (used when an administrator creates an account): the new person gets a
// single-use link to choose their own password, valid for 72 hours, and cannot sign in until
// they do. It reuses the "Set a new password" screen. The real backend emails the link.
// Returns the token (the mock shows it in development builds, since no email is sent).
export function issueInvitation(userId) {
    for (const [token, entry] of resetTokens) if (entry.userId === userId) resetTokens.delete(token)
    const token = `invite-${globalThis.crypto.randomUUID()}`
    resetTokens.set(token, {
        userId,
        expiresAt: plusMinutes(toManilaIso(getNow()), INVITATION_HOURS * 60),
    })
    awaitingPassword.add(userId)
    return token
}