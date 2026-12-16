// All SQL for appointment_requests and the rows created with them. Shared by the public form (Feature 4)
// and by staff encoding (Feature 5).

// A short text key for "the same person asking for the same time". Two submissions with the same key take turns
// (advisory lock), so a double-click cannot create the request twice.
export const submissionLockKey = ({ email, phoneDigits, startAt }) =>
    `request-intake|${email}|${phoneDigits}|${startAt.toISOString()}`

  // Held until the end of the transaction. hashtext() turns the text key into the number PostgreSQL's lock needs.
export async function acquireSubmissionLock(db, key) {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
}

  // Returns the new row, or null if that reference number already exists (the caller then tries another).
  // ON CONFLICT DO NOTHING means a collision does not abort the transaction.
export async function insertRequest(db, { referenceNumber, source, name, email, phone, purpose, startAt, endAt, internalNotes = null, encodedBy = null }) {
    const { rows } = await db.query(
        `INSERT INTO appointment_requests
            (reference_number, source, requester_name, requester_email, requester_phone, purpose,
            preferred_start_at, preferred_end_at, internal_notes, status, encoded_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10)
        ON CONFLICT (reference_number) DO NOTHING
        RETURNING id, reference_number`,
        [referenceNumber, source, name, email || null, phone || null, purpose, startAt, endAt, internalNotes, encodedBy],
    )
    return rows[0] ?? null
}

export async function insertStatusHistory(db, { requestId, oldStatus = null, newStatus, changedBy = null, reason = null }) {
    await db.query(
        `INSERT INTO appointment_status_history (request_id, old_status, new_status, changed_by, reason)
        VALUES ($1, $2, $3, $4, $5)`,
        [requestId, oldStatus, newStatus, changedBy, reason],
    )
}

  // A row in the email outbox. Feature 9 sends it; nothing secret is needed to build the email later (it is
  // written from the request itself), so unlike an account link it can safely wait here.
export async function insertNotification(db, { requestId, recipientEmail, templateKey }) {
    await db.query(
        `INSERT INTO email_notifications (request_id, recipient_email, template_key, status, attempt_count, next_attempt_at)
        VALUES ($1, $2, $3, 'queued', 0, now())`,
        [requestId, recipientEmail, templateKey],
    )   
}

  // The same contact details asking for the same time a moment ago (a double-click, a retry after a slow page).
  // Only pending ONLINE requests count. `email` is lowercase, `phoneDigits` has only digits; empty means "not given".
export async function findLikelyDuplicate(db, { email, phoneDigits, startAt, windowMinutes }) {
    const { rows } = await db.query(
        `SELECT id FROM appointment_requests
        WHERE status = 'pending' AND source = 'online'
            AND preferred_start_at = $1
            AND created_at > now() - make_interval(mins => $2)
            AND ( ($3::text <> '' AND lower(requester_email) = $3)
                OR ($4::text <> '' AND regexp_replace(coalesce(requester_phone, ''), '\\D', '', 'g') = $4) )
        LIMIT 1`,
        [startAt, windowMinutes, email, phoneDigits],
    )
    return rows.length > 0
}
