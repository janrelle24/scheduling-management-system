// Session cookie settings, shared by login and logout so both use identical attributes.
export const SESSION_COOKIE = 'vmasms_session'

export function sessionCookieOptions(config){
    return {
        httpOnly: true, // JavaScript in the page can never read it (limits damage from XSS)
        sameSite: 'lax', // not sent on cross-site POSTs (first layer of CSRF protection)
        secure: config.nodeEnv === 'production', // HTTPS only in production
        path: '/api', // the browser sends it only to the API
    }
}