import net from 'node:net'

// `db` can be the pool OR a transaction client: both have .query(). Passing the client
// lets the audit entry be saved in the SAME transaction as the action it records.
export async function insertAuditLog(db, { userId = null, action, entityType = null, entityId = null, details = {}, ipAddress = null }) {
    await db.query(
        `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address)
        VALUES ($1, $2, $3, $4, $5, $6)`,
        [userId, action, entityType, entityId, JSON.stringify(details), net.isIP(ipAddress ?? '') ? ipAddress : null],
    )
}
