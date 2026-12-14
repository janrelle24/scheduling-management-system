// All SQL about users lives here. Controllers and services never write SQL.
// Rows come back in snake_case from PostgreSQL; services convert to the camelCase the frontend uses.

// One query returns the account AND its stored permissions (array_agg collapses the rows).
export async function findByEmailWithPermissions(db, email) {
    const { rows } = await db.query(
        `SELECT u.id, u.full_name, u.email, u.password_hash, u.role, u.is_active,
                COALESCE(array_agg(p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
            FROM users u
            LEFT JOIN user_permissions p ON p.user_id = u.id
            WHERE lower(u.email) = lower($1)
            GROUP BY u.id`,
        [email],
    )
    return rows[0] ?? null
}

export async function insertUser(db, { fullName, email, passwordHash, role }) {
    const { rows } = await db.query(
        `INSERT INTO users (full_name, email, password_hash, role)
        VALUES ($1, $2, $3, $4)
        RETURNING id, full_name, email, role`,
        [fullName, email, passwordHash, role],
    )
    return rows[0]
}

export async function insertPermissions(db, userId, permissions) {
    if (permissions.length === 0) return
    await db.query(
        `INSERT INTO user_permissions (user_id, permission)
        SELECT $1, unnest($2::varchar[])`,
        [userId, permissions],
    )
}

// ---- Feature 3: account management ----

// All accounts (deactivated ones too) with their stored permissions. A safety cap, not paging: an office has few accounts.
export async function listAllWithPermissions(db, limit = 1000) {
    const { rows } = await db.query(
        `SELECT u.id, u.full_name, u.email, u.role, u.is_active,
                COALESCE(array_agg(p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
            FROM users u
            LEFT JOIN user_permissions p ON p.user_id = u.id
            GROUP BY u.id
            ORDER BY lower(u.full_name), u.created_at
            LIMIT $1`,
        [limit],
    )
    return rows
}

export async function findByIdWithPermissions(db, id) {
    const { rows } = await db.query(
        `SELECT u.id, u.full_name, u.email, u.role, u.is_active,
                COALESCE(array_agg(p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
            FROM users u
            LEFT JOIN user_permissions p ON p.user_id = u.id
            WHERE u.id = $1
            GROUP BY u.id`,
        [id],
    )
    return rows[0] ?? null
}

export async function emailExists(db, email) {
    const { rows } = await db.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [email])
    return rows.length > 0
}

  // Locks every ACTIVE administrator row until the transaction ends. Always in the same order (by id), so
  // two transactions doing this cannot deadlock; the second simply waits for the first. This is what makes
  // "never leave the office without an administrator" safe when two administrators act at the same moment.
export async function lockActiveAdministrators(db) {
    const { rows } = await db.query(
        `SELECT id FROM users WHERE role = 'administrator' AND is_active ORDER BY id FOR UPDATE`,
    )
    return rows.map((row) => row.id)
}

  // Locks one account row (null if it does not exist).
export async function lockUser(db, id) {
    const { rows } = await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id])
    return rows[0] ?? null
}

export async function updateUserFields(db, id, { fullName, role, isActive }) {
    await db.query('UPDATE users SET full_name = $2, role = $3, is_active = $4 WHERE id = $1', [id, fullName, role, isActive])
}

export async function replacePermissions(db, userId, permissions) {
    await db.query('DELETE FROM user_permissions WHERE user_id = $1', [userId])
    await insertPermissions(db, userId, permissions)
}

export async function setPasswordHash(db, userId, passwordHash) {
    await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, passwordHash])
}
