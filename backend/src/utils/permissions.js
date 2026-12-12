// The 14 permission keys (they match the frontend and the database CHECK constraint).
export const PERMISSIONS = [
    'requests.view',
    'requests.create',
    'appointments.view',
    'appointments.approve',
    'appointments.reject',
    'appointments.cancel',
    'appointments.reschedule',
    'appointments.complete',
    'reports.view',
    'reports.export',
    'settings.manage',
    'audit_logs.view',
    'email_notifications.view',
    'users.manage',
]

  // Administrators always hold these two, whatever is stored (approved frontend decision).
const ALWAYS_FOR_ADMINISTRATORS = ['users.manage', 'settings.manage']

  // What this person may actually do: stored permissions plus the administrator rule.
export function effectivePermissions(role, stored = []) {
    const all = new Set(stored)
    if (role === 'administrator') ALWAYS_FOR_ADMINISTRATORS.forEach((key) => all.add(key))
    return [...all].sort()
}

  // Same "any one is enough" rule as the frontend. No required list = any signed-in user.
export function hasAnyPermission(user, required) {
    if (!user) return false
    if (!required || required.length === 0) return true
    return required.some((key) => user.permissions.includes(key))
}
