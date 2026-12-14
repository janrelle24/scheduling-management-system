import { withTransaction } from '../db/transaction.js'
import { insertAuditLog } from '../repositories/audit.repository.js'
import { createToken } from '../repositories/authTokens.repository.js'
import { deleteAllSessionsForUser } from '../repositories/sessions.repository.js'
import {
    emailExists,
    findByIdWithPermissions,
    insertPermissions,
    insertUser,
    listAllWithPermissions,
    lockActiveAdministrators,
    lockUser,
    replacePermissions,
    updateUserFields,
} from '../repositories/users.repository.js'
import { ApiError } from '../utils/ApiError.js'
import { effectivePermissions, normalizePermissions } from '../utils/permissions.js'
import { generateToken, hashToken } from '../utils/tokens.js'
import { cleanName, normalizeEmail, validateAccountForm } from '../validators/users.validators.js'
import { deliverAccountLink } from './accountLinks.service.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = () => new ApiError(404, 'not_found', 'Account not found.')
const validationFailed = (fieldErrors) => new ApiError(422, 'validation_failed', 'Please correct the highlighted fields.', { fieldErrors })
const invalidPermission = (invalid) =>
    new ApiError(422, 'invalid_permission', 'Invalid role or permission assignment.', {
        fieldErrors: { permissions: 'One or more permissions cannot be given to this role.' },
        invalid,
    })
const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index])

// The account shape the frontend uses. NEVER a password hash. Permissions are what the person can really do
// (stored ones plus an administrator's fixed ones), the same as GET /auth/me.
export function toAccount(row) {
    return {
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        role: row.role,
        isActive: row.is_active,
        permissions: effectivePermissions(row.role, row.permissions),
    }
}

// GET /users
export async function listUsers(pool) {
    const rows = await listAllWithPermissions(pool)
    return { items: rows.map(toAccount), total: rows.length }
}

// GET /users/:id
export async function getUser(pool, id) {
  if (!UUID.test(id)) throw notFound() // a malformed id is simply "not found", not a database error
    const row = await findByIdWithPermissions(pool, id)
    if (!row) throw notFound()
    return toAccount(row)
}

// POST /users: create the account WITHOUT a password and invite the person to choose one.
// Until they do, the account cannot sign in (no password hash).
export async function createUser({ pool, config, actor, values, ip, log }) {
    const fieldErrors = validateAccountForm(values)
    if (Object.keys(fieldErrors).length > 0) throw validationFailed(fieldErrors)

    const email = normalizeEmail(values.email)
    const duplicate = () => new ApiError(409, 'duplicate_email', 'An account with this email already exists.', {
        fieldErrors: { email: 'An account with this email already exists.' },
    })
    if (await emailExists(pool, email)) throw duplicate()

    const checked = normalizePermissions(values.role, values.permissions ?? [])
    if (checked.invalid.length > 0) throw invalidPermission(checked.invalid)

    const token = generateToken()
    let account
    try {
        account = await withTransaction(pool, async (client) => {
        const user = await insertUser(client, { fullName: cleanName(values.fullName), email, passwordHash: null, role: values.role })
        await insertPermissions(client, user.id, checked.permissions)
        await createToken(client, {
            userId: user.id,
            purpose: 'invitation',
            tokenHash: hashToken(token), // only the hash is stored
            ttlMinutes: config.invitationHours * 60,
        })
        await insertAuditLog(client, {
            userId: actor.id,
            action: 'user.created',
            entityType: 'user',
            entityId: user.id,
            details: { targetName: user.full_name, role: user.role },
            ipAddress: ip,
        })
        return toAccount({ ...user, is_active: true, permissions: checked.permissions })
        })
    } catch (error) {
        if (error.code === '23505') throw duplicate() // two administrators created the same email at the same moment
        throw error
    }

    // Only after the account exists: send (or, for now, log) the invitation. A delivery problem does not undo the
    // account: the person can still use "Forgot password" to receive a link.
    try {
        await deliverAccountLink({ config, log, kind: 'invitation', user: { email }, token })
    } catch (error) {
        log.error({ err: error }, 'could not deliver the invitation link')
    }
    return { user: account, invitation: 'queued' }
}

// PATCH /users/:id: any of fullName, role, permissions, isActive. Everything in ONE transaction.
export async function updateUser({ pool, actor, id, values, ip }) {
    if (!UUID.test(id)) throw notFound()

    return withTransaction(pool, async (client) => {
        // Lock every active administrator FIRST (always in the same order), then the account itself. Two
        // administrators changing accounts at the same moment therefore take turns, and the "last administrator"
        // check below always sees the truth.
        const activeAdministrators = await lockActiveAdministrators(client)
        if (!(await lockUser(client, id))) throw notFound()
        const current = await findByIdWithPermissions(client, id)

        const next = {
        fullName: values.fullName ?? current.full_name,
        role: values.role ?? current.role,
        isActive: values.isActive ?? current.is_active,
        }
        const fieldErrors = validateAccountForm({ fullName: next.fullName, role: next.role }, { requireEmail: false })
        if (Object.keys(fieldErrors).length > 0) throw validationFailed(fieldErrors)

        const checked = normalizePermissions(next.role, values.permissions ?? current.permissions)
        if (checked.invalid.length > 0) throw invalidPermission(checked.invalid)

        const newName = cleanName(next.fullName)
        const before = [...current.permissions].sort()
        const nameChanged = newName !== current.full_name
        const roleChanged = next.role !== current.role
        const activeChanged = next.isActive !== current.is_active
        const permissionsChanged = !sameList(before, checked.permissions)
        if (!nameChanged && !roleChanged && !activeChanged && !permissionsChanged) {
        return { user: toAccount(current), changed: false }
        }

        // The office must always keep an active administrator (UC-07).
        const wasActiveAdministrator = current.role === 'administrator' && current.is_active
        const staysActiveAdministrator = next.role === 'administrator' && next.isActive
        if (wasActiveAdministrator && !staysActiveAdministrator && activeAdministrators.length <= 1) {
        throw new ApiError(
            409,
            'last_administrator',
            `${current.full_name} is the last active administrator. Assign another administrator first.`,
            { action: next.isActive ? 'change_role' : 'deactivate' },
        )
        }

        await updateUserFields(client, id, { fullName: newName, role: next.role, isActive: next.isActive })
        if (permissionsChanged) await replacePermissions(client, id, checked.permissions)
        if (activeChanged && !next.isActive) await deleteAllSessionsForUser(client, id) // deactivated: signed out everywhere

        const audit = (action, details) =>
        insertAuditLog(client, { userId: actor.id, action, entityType: 'user', entityId: id, details: { targetName: newName, ...details }, ipAddress: ip })
        if (nameChanged || roleChanged) {
        await audit('user.updated', {
            changes: {
            ...(nameChanged ? { fullName: { from: current.full_name, to: newName } } : {}),
            ...(roleChanged ? { role: { from: current.role, to: next.role } } : {}),
            },
        })
        }
        if (permissionsChanged) {
        await audit('user.permissions_changed', {
            added: checked.permissions.filter((key) => !before.includes(key)),
            removed: before.filter((key) => !checked.permissions.includes(key)),
        })
        }
        if (activeChanged) await audit(next.isActive ? 'user.activated' : 'user.deactivated', {})

        return {
        user: toAccount({ ...current, full_name: newName, role: next.role, is_active: next.isActive, permissions: checked.permissions }),
        changed: true,
        }
    })
}
