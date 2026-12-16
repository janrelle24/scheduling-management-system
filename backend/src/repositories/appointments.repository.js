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

// Is there a CONFIRMED appointment that overlaps this time (widened by the buffer on both sides)?
// Only used to warn the requester; a pending request reserves nothing and is never refused because of this.
export async function existsConfirmedOverlapping(db, startAt, endAt, bufferMinutes) {
    const { rows } = await db.query(
        `SELECT 1 FROM appointments
            WHERE status = 'confirmed'
            AND tstzrange(start_at, end_at, '[)') &&
                tstzrange($1::timestamptz - make_interval(mins => $3), $2::timestamptz + make_interval(mins => $3), '[)')
            LIMIT 1`,
        [startAt, endAt, bufferMinutes],
    )
    return rows.length > 0
}
