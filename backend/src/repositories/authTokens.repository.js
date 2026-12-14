// Invitation and password-reset links. Only token HASHES are ever stored or passed in here.

export async function createToken(db, { userId, purpose, tokenHash, ttlMinutes }) {
    await db.query(
        `INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at)
        VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
        [userId, purpose, tokenHash, ttlMinutes],
    )
}

  // A newer link replaces older ones: remove this person's links that were never used.
export async function deleteUnusedForUser(db, userId) {
    await db.query('DELETE FROM auth_tokens WHERE user_id = $1 AND used_at IS NULL', [userId])
}

  // Is this link still good? Unused, not expired, and its account still active.
  // "Unknown", "used", "expired" and "account deactivated" all give the same answer: null.
export async function findUsableByHash(db, tokenHash) {
    const { rows } = await db.query(
        `SELECT t.id, t.user_id, t.purpose
            FROM auth_tokens t
            JOIN users u ON u.id = t.user_id
            WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now() AND u.is_active`,
        [tokenHash],
    )
    return rows[0] ?? null
}

  // Spends the link. This ONE statement both checks and spends it, so of two simultaneous attempts exactly
  // one gets a row back. (A separate "check, then mark as used" would let both through.)
export async function consumeToken(db, tokenHash) {
    const { rows } = await db.query(
        `UPDATE auth_tokens t SET used_at = now()
            WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now()
            AND EXISTS (SELECT 1 FROM users u WHERE u.id = t.user_id AND u.is_active)
            RETURNING t.id, t.user_id, t.purpose`,
        [tokenHash],
    )
    return rows[0] ?? null
}
