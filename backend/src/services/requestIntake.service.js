import { insertAuditLog } from '../repositories/audit.repository.js'
import { insertNotification, insertRequest, insertStatusHistory } from '../repositories/requests.repository.js'
import { generateReferenceNumber } from '../utils/referenceNumber.js'

const MAX_REFERENCE_ATTEMPTS = 5

// Creates ONE new Pending request with everything that must come with it, inside the caller's transaction.
// Shared by the public form (source 'online', no actor) and, in Feature 5, by staff encoding ('in_person', actor).
//   values:   { name, email, phone, purpose, internalNotes }  (already validated and cleaned; '' means none)
//   settings: the scheduling settings (for the acknowledgement switch)
// Returns { id, referenceNumber, acknowledgement: 'queued' | 'none' }.
export async function createPendingRequest(client, { source, values, startAt, endAt, actor = null, settings, ip, now = new Date(), generateReference = generateReferenceNumber }) {
  // A reference number is random, so two requests can (very rarely) draw the same one: the unique index refuses
  // the second and we simply draw again.
    let created = null
    for (let attempt = 0; attempt < MAX_REFERENCE_ATTEMPTS && !created; attempt += 1) {
        created = await insertRequest(client, {
        referenceNumber: generateReference(now),
        source,
        name: values.name,
        email: values.email,
        phone: values.phone,
        purpose: values.purpose,
        startAt,
        endAt,
        internalNotes: values.internalNotes || null,
        encodedBy: actor?.id ?? null,
        })
    }
    if (!created) throw new Error('Could not create a unique reference number')

    await insertStatusHistory(client, { requestId: created.id, newStatus: 'pending', changedBy: actor?.id ?? null })

    // The acknowledgement email: only with an address, and only while the office has it switched on.
    // This writes the outbox row; sending is Feature 9.
    let acknowledgement = 'none'
    if (values.email && settings.sendAcknowledgement !== false) {
        await insertNotification(client, { requestId: created.id, recipientEmail: values.email, templateKey: 'acknowledgement' })
        acknowledgement = 'queued'
    }

    await insertAuditLog(client, {
        userId: actor?.id ?? null, // nobody is signed in for an online submission
        action: 'request.created',
        entityType: 'request',
        entityId: created.id,
        details: { source },
        ipAddress: ip,
    })
    return { id: created.id, referenceNumber: created.reference_number, acknowledgement }
}
