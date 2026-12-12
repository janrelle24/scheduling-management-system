import { insertAuditLog } from '../repositories/audit.repository.js'
import { ApiError } from '../utils/ApiError.js'
import { hasAnyPermission } from '../utils/permissions.js'

// Use AFTER requireAuth:   router.get('/x', requireAuth, requirePermission('reports.view'), handler)
// Several keys mean "any one of them is enough" (same rule as the frontend).
// The frontend hides buttons, but THIS is the real check.
export function requirePermission(...required) {
    return async function checkPermission(req, res, next) {
        if (!req.user) throw new ApiError(401, 'unauthenticated', 'Please sign in again.')

        if (!hasAnyPermission(req.user, required)) {
        try {
            // Security event (UC-07). No query string: it could carry personal data.
            await insertAuditLog(req.app.locals.pool, {
            userId: req.user.id,
            action: 'security.access_denied',
            details: { method: req.method, path: req.originalUrl.split('?')[0], required },
            ipAddress: req.ip,
            })
        } catch (error) {
            req.log.error({ err: error }, 'could not write security.access_denied audit entry')
        }
        throw new ApiError(403, 'forbidden', "You don't have permission to do that.")
        }
        next()
    }
}
