// All SQL for system_settings. The scheduling configuration is one row (key 'scheduling').
const KEY = 'scheduling'

// `forUpdate` locks the row until the transaction ends, so two administrators saving at the same time
// are handled one after the other (the second then sees the first one's new version).
export async function getSchedulingRow(db, { forUpdate = false } = {}) {
    const { rows } = await db.query(
        `SELECT value, updated_by, updated_at FROM system_settings WHERE key = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
        [KEY],
    )
    return rows[0] ?? null
}

export async function saveSchedulingRow(db, { value, userId }) {
    await db.query('UPDATE system_settings SET value = $2, updated_by = $3 WHERE key = $1', [KEY, JSON.stringify(value), userId])
}
