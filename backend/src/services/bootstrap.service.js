import { withTransaction } from '../db/transaction.js'
import { insertAuditLog } from '../repositories/audit.repository.js'
import { insertPermissions, insertUser } from '../repositories/users.repository.js'
import { ApiError } from '../utils/ApiError.js'
import { hashPassword, PASSWORD_LIMITS } from '../utils/password.js'

// The first administrator's permissions mirror the frontend's sample administrator.
// (users.manage and settings.manage are also granted automatically to every administrator.)
export const DEFAULT_ADMIN_PERMISSIONS = [
    'users.manage',
    'settings.manage',
    'audit_logs.view',
    'email_notifications.view',
    'requests.view',
    'appointments.view',
    'reports.view',
]

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Creates an administrator account. Used by `npm run create-admin` (nobody can sign in until
// one administrator exists). Emails are stored in lowercase.
export async function createAdministrator(pool, { fullName, email, password }) {
    const name = (fullName ?? '').trim()
    const mail = (email ?? '').trim().toLowerCase()
    const fieldErrors = {}
    if (name.length < 2 || name.length > 150) fieldErrors.fullName = 'Name must be 2 to 150 characters.'
    if (!EMAIL_PATTERN.test(mail) || mail.length > 255) fieldErrors.email = 'Enter a valid email address.'
    if (typeof password !== 'string' || password.length < PASSWORD_LIMITS.min || password.length > PASSWORD_LIMITS.max) {
        fieldErrors.password = `Password must be ${PASSWORD_LIMITS.min} to ${PASSWORD_LIMITS.max} characters.`
    }
    if (Object.keys(fieldErrors).length > 0) {
        throw new ApiError(422, 'validation_failed', 'Please correct the highlighted fields.', { fieldErrors })
    }

    const passwordHash = await hashPassword(password)

    try {
        return await withTransaction(pool, async (client) => {
        const user = await insertUser(client, { fullName: name, email: mail, passwordHash, role: 'administrator' })
        await insertPermissions(client, user.id, DEFAULT_ADMIN_PERMISSIONS)
        await insertAuditLog(client, {
            userId: null, // nobody was signed in: this is the bootstrap
            action: 'user.created',
            entityType: 'user',
            entityId: user.id,
            details: { role: 'administrator', source: 'create-admin script' },
        })
        return { id: user.id, fullName: user.full_name, email: user.email }
        })
    } catch (error) {
        if (error.code === '23505') {
        throw new ApiError(409, 'duplicate_email', 'An account with this email already exists.')
        }
        throw error
    }
}
