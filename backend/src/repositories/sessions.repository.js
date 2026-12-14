export async function createSession(db, { userId, tokenHash, maxHours }) {
    const { rows } = await db.query(
        `INSERT INTO sessions (user_id, token_hash, expires_at)
        VALUES ($1, $2, now() + make_interval(hours => $3))
        RETURNING id`,
        [userId, tokenHash, maxHours],
    )
    return rows[0]
}

  // THE authentication query. A session counts only if ALL of these hold:
  //   - the token matches,
  //   - it has not passed its absolute expiry,
  //   - the person was active within the idle window,
  //   - the account is still active (deactivation ends access on the very next request).
  // Permissions are read fresh every time, so a permission change also applies at once.
export async function findActiveSession(db, tokenHash, idleMinutes) {
    const { rows } = await db.query(
        `SELECT s.id AS session_id, u.id, u.full_name, u.email, u.role,
                COALESCE(array_agg(p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN user_permissions p ON p.user_id = u.id
            WHERE s.token_hash = $1
            AND s.expires_at > now()
            AND s.last_seen_at > now() - make_interval(mins => $2)
            AND u.is_active
            GROUP BY s.id, u.id`,
        [tokenHash, idleMinutes],
    )
    return rows[0] ?? null
}

  // Slides the idle window forward, but writes at most once a minute per session
  // (otherwise every request would cause a database write).
export async function touchSession(db, sessionId) {
    await db.query(
        `UPDATE sessions SET last_seen_at = now()
            WHERE id = $1 AND last_seen_at < now() - interval '1 minute'`,
        [sessionId],
    )
}

export async function deleteSessionByTokenHash(db, tokenHash) {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash])
}

  // Housekeeping at login: remove this person's sessions that can no longer be used.
export async function deleteDeadSessionsForUser(db, userId, idleMinutes) {
    await db.query(
        `DELETE FROM sessions
            WHERE user_id = $1
            AND (expires_at <= now() OR last_seen_at <= now() - make_interval(mins => $2))`,
        [userId, idleMinutes],
    )
}

// Ends EVERY session of one person (deactivation, password change).
export async function deleteAllSessionsForUser(db, userId) {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [userId])
}