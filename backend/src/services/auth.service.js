import { withTransaction } from '../db/transaction.js'
import { insertAuditLog } from '../repositories/audit.repository.js'
import {
    createSession,
    deleteDeadSessionsForUser,
    deleteSessionByTokenHash,
} from '../repositories/sessions.repository.js'
import { findByEmailWithPermissions } from '../repositories/users.repository.js'
import { ApiError } from '../utils/ApiError.js'
import { effectivePermissions } from '../utils/permissions.js'
import { verifyAgainstDummy, verifyPassword } from '../utils/password.js'
import { generateSessionToken, hashToken } from '../utils/tokens.js'

// The account shape sent to the browser. Never a password hash.
export function toPublicUser(row) {
    return {
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        role: row.role,
        permissions: effectivePermissions(row.role, row.permissions),
    }
}

// Unknown email, wrong password, deactivated account and "invited but no password yet" must all
// look exactly the same to the caller (UC-07, API-10).
const invalidCredentials = () =>
    new ApiError(401, 'invalid_credentials', 'Incorrect email or password. Try again.')

export async function login({ pool, config, email, password, ip, previousToken, log }) {
    const user = await findByEmailWithPermissions(pool, email)

    // Always spend the same effort, even when there is nothing to compare against.
    const passwordOk = user?.password_hash
        ? await verifyPassword(user.password_hash, password)
        : await verifyAgainstDummy(password)

    if (!user || !user.is_active || !passwordOk) {
        try {
            // The email is recorded (to spot attacks); the password never is.
            await insertAuditLog(pool, {
            action: 'auth.login_failed',
            entityType: 'user',
            details: { email: email.toLowerCase().slice(0, 255), result: 'failed' },
            ipAddress: ip,
            })
        } catch (error) {
            // A broken audit write must not turn a normal "wrong password" into a server error.
            log?.error({ err: error }, 'could not write auth.login_failed audit entry')
        }
        throw invalidCredentials()
    }

    // Success: a brand-new token every time (never reuse one: prevents session fixation).
    const token = generateSessionToken()
    await withTransaction(pool, async (client) => {
        if (previousToken) await deleteSessionByTokenHash(client, hashToken(previousToken))
        await deleteDeadSessionsForUser(client, user.id, config.sessionIdleMinutes)
        await createSession(client, { userId: user.id, tokenHash: hashToken(token), maxHours: config.sessionMaxHours })
    })

    return { token, user: toPublicUser(user) }
}

export async function logout({ pool, token }) {
    if (token) await deleteSessionByTokenHash(pool, hashToken(token))
}