// WHERE invitation and password-reset links go. Email sending is Feature 9, so for now this is only a seam:
//
//  - development (DEV_LOG_ACCOUNT_LINKS=true): the link is printed in the server log, clearly marked, so the
//    flow can be used and tested. The setting is refused at startup in production.
//  - otherwise: nothing is delivered, and a warning says so. The link itself is NOT logged.
//
// The raw token exists only in memory, right here: it must never be stored (only its hash is), so it cannot
// wait in the email outbox either. Feature 9 replaces the body of deliverAccountLink with real sending.

// Invitations and resets share one screen in the frontend: /reset-password?token=...
export const buildAccountLink = (config, token) => `${config.appBaseUrl}/reset-password?token=${encodeURIComponent(token)}`

export async function deliverAccountLink({ config, log, kind, user, token }) {
    if (config.devLogAccountLinks) {
        log.info(
        { kind, email: user.email, link: buildAccountLink(config, token) },
        'DEV ONLY: no email is sent. Open this link to continue',
        )
    } else {
        log.warn({ kind }, 'Email delivery is not configured: the account link was NOT delivered')
    }
}
