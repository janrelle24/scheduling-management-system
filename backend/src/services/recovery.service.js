import { withTransaction } from '../db/transaction.js'
import { consumeToken, createToken, deleteUnusedForUser, findUsableByHash } from '../repositories/authTokens.repository.js'
import { insertAuditLog } from '../repositories/audit.repository.js'
import { deleteAllSessionsForUser } from '../repositories/sessions.repository.js'
import { findByEmailWithPermissions, setPasswordHash } from '../repositories/users.repository.js'
import { ApiError } from '../utils/ApiError.js'
import { hashPassword, validateNewPassword } from '../utils/password.js'
import { generateToken, hashToken } from '../utils/tokens.js'
import { deliverAccountLink } from './accountLinks.service.js'

// POST /auth/forgot-password. The caller answers the same way whatever happens here (no account leak).
// Only an ACTIVE account gets a link; a newer link replaces older ones. An invited account that never chose
// a password is active too, so this also works as "send me a new invitation".
export async function requestPasswordReset({ pool, config, email, log }) {
    const user = await findByEmailWithPermissions(pool, email)
    if (!user || !user.is_active) return

    const token = generateToken()
    await withTransaction(pool, async (client) => {
        await deleteUnusedForUser(client, user.id)
        await createToken(client, {
        userId: user.id,
        purpose: 'password_reset',
        tokenHash: hashToken(token),
        ttlMinutes: config.resetLinkMinutes,
        })
    })
    try {
        await deliverAccountLink({ config, log, kind: 'password_reset', user: { email: user.email }, token })
    } catch (error) {
        // The answer to the requester must not depend on whether delivery worked.
        log.error({ err: error }, 'could not deliver the password reset link')
    }
}

// POST /auth/check-reset-token: is this link still good? Never says WHY it is not.
export async function isResetTokenValid({ pool, token }) {
    if (typeof token !== 'string' || token === '') return false
    return Boolean(await findUsableByHash(pool, hashToken(token)))
}

const invalidToken = () => new ApiError(400, 'invalid_token', 'This reset link is invalid or has expired.')

// POST /auth/reset-password: also how an invited person chooses their first password.
// Order matters: the LINK is checked first (a bad link learns nothing about the password rule), then the
// password rule (a weak password does NOT spend the link), then everything happens in one transaction.
export async function resetPassword({ pool, token, newPassword, ip }) {
    if (typeof token !== 'string' || token === '') throw invalidToken()
    const tokenHash = hashToken(token)
    if (!(await findUsableByHash(pool, tokenHash))) throw invalidToken()

    const passwordError = validateNewPassword(newPassword)
    if (passwordError) {
        throw new ApiError(422, 'validation_failed', 'Please correct the highlighted fields.', { fieldErrors: { newPassword: passwordError } })
    }

    // Hashing is slow on purpose; do it BEFORE the transaction so no lock is held meanwhile.
    const passwordHash = await hashPassword(newPassword)

    await withTransaction(pool, async (client) => {
        // Spend the link. If another request spent it in the meantime this returns nothing: the link is gone.
        const spent = await consumeToken(client, tokenHash)
        if (!spent) throw invalidToken()

        await setPasswordHash(client, spent.user_id, passwordHash)
        await deleteAllSessionsForUser(client, spent.user_id) // anyone signed in with the old password is signed out
        await deleteUnusedForUser(client, spent.user_id) // and every other link of this account stops working
        await insertAuditLog(client, {
        userId: spent.user_id,
        action: 'auth.password_changed',
        entityType: 'user',
        entityId: spent.user_id,
        details: { via: spent.purpose === 'invitation' ? 'invitation' : 'reset' }, // never the password or the token
        ipAddress: ip,
        })
    })
}
