import { SESSION_COOKIE } from '../config/session.js'
import { findActiveSession, touchSession } from '../repositories/sessions.repository.js'
import { ApiError } from '../utils/ApiError.js'
import { effectivePermissions } from '../utils/permissions.js'
import { hashToken } from '../utils/tokens.js'

// Put this on any route that needs a signed-in user. It sets req.user (fresh from the database).
// Express 5 forwards errors thrown in async middleware to the error handler automatically.
export async function requireAuth(req, res, next) {
    const token = req.cookies?.[SESSION_COOKIE]
    if (typeof token !== 'string' || token.length === 0 || token.length > 200) {
        throw new ApiError(401, 'unauthenticated', 'Please sign in again.')
    }

    const { pool, config } = req.app.locals
    const row = await findActiveSession(pool, hashToken(token), config.sessionIdleMinutes)
    if (!row) throw new ApiError(401, 'unauthenticated', 'Your session has ended. Please sign in again.')

    await touchSession(pool, row.session_id)
    req.user = {
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        role: row.role,
        permissions: effectivePermissions(row.role, row.permissions),
    }
    next()
}
