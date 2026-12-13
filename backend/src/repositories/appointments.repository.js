// Confirmed appointments that have not finished yet, oldest first, with their request's reference number.
// Read-only for now; later features add the queries that create and change appointments.
export async function findUpcomingConfirmed(db) {
    const { rows } = await db.query(
        `SELECT a.id, a.request_id, r.reference_number, a.start_at, a.end_at
                FROM appointments a
                JOIN appointment_requests r ON r.id = a.request_id
            WHERE a.status = 'confirmed' AND a.end_at > now()
            ORDER BY a.start_at`,
    )
    return rows
}
