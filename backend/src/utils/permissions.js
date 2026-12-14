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

export const allowedPermissions = (role) =>
  role === 'administrator' ? [...STAFF_ALLOWED, ...ADMIN_OPTIONAL, ...ALWAYS_FOR_ADMINISTRATORS] : STAFF_ALLOWED

// What a role may actually be given (the same rule as the frontend's accountPermissions.js):
//   permissions: de-duplicated and sorted, with an administrator's fixed ones added
//   invalid:     what was asked for but this role may not hold (the caller refuses these)
export function normalizePermissions(role, permissions) {
  const allowed = allowedPermissions(role)
  const invalid = [...new Set(permissions.filter((key) => !allowed.includes(key)))]
  const kept = new Set(permissions.filter((key) => allowed.includes(key)))
  if (role === 'administrator') ALWAYS_FOR_ADMINISTRATORS.forEach((key) => kept.add(key))
  return { permissions: [...kept].sort(), invalid }
}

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
