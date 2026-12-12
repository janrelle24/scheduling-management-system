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
