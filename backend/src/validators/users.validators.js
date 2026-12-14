import { z } from 'zod'

// The rules for the Staff Accounts screen, ported from the frontend's validateAccountForm so the server
// gives the same messages and field names. (The browser's copy is a convenience; THIS is the check that counts.)
export const ACCOUNT_LIMITS = { nameMin: 2, nameMax: 150, emailMax: 255 }
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const cleanName = (name) => name.trim().replace(/\s+/g, ' ')
export const normalizeEmail = (email) => email.trim().toLowerCase() // emails are unique ignoring case and spaces

export function validateAccountForm({ fullName, email, role }, { requireEmail = true } = {}) {
    const errors = {}
    const name = cleanName(fullName)
    if (name.length < ACCOUNT_LIMITS.nameMin) errors.fullName = 'Enter the full name.'
    else if (name.length > ACCOUNT_LIMITS.nameMax) errors.fullName = `Use ${ACCOUNT_LIMITS.nameMax} characters or fewer.`
    if (requireEmail) {
        const mail = (email ?? '').trim()
        if (!mail) errors.email = 'Enter the work email.'
        else if (!EMAIL_PATTERN.test(mail) || mail.length > ACCOUNT_LIMITS.emailMax) errors.email = 'Enter a valid work email.'
    }
    if (role !== 'staff' && role !== 'administrator') errors.role = 'Choose a role.'
    return errors
}

// Shape (types) only. The rules above and the permission rules run in the service.
const permissionList = z
    .array(z.string().max(100), { error: 'One or more permissions cannot be given to this role.' })
    .max(50, 'One or more permissions cannot be given to this role.')

    export const createUserSchema = z.object({
    fullName: z.string({ error: 'Enter the full name.' }).max(1000, 'Use 150 characters or fewer.'),
    email: z.string({ error: 'Enter the work email.' }).max(1000, 'Enter a valid work email.'),
    role: z.string({ error: 'Choose a role.' }).max(50, 'Choose a role.'),
    permissions: permissionList.optional(),
})

// Any of these may be sent; at least one must be. (An email cannot be changed: it is not read at all.)
export const updateUserSchema = z
    .object({
        fullName: z.string({ error: 'Enter the full name.' }).max(1000, 'Use 150 characters or fewer.').optional(),
        role: z.string({ error: 'Choose a role.' }).max(50, 'Choose a role.').optional(),
        permissions: permissionList.optional(),
        isActive: z.boolean({ error: 'Choose yes or no.' }).optional(),
    })
    .refine((values) => Object.keys(values).length > 0, { error: 'Nothing to change.' })
