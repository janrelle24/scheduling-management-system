// Reads and validates configuration from environment variables.
// Fails fast with a clear message so a bad setup is caught at startup, not mid-request.
const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']
const NODE_ENVS = ['development', 'test', 'production']

export function loadConfig(env = process.env) {
    const problems = []

    const nodeEnv = env.NODE_ENV || 'development'
    if (!NODE_ENVS.includes(nodeEnv)) problems.push(`NODE_ENV must be one of: ${NODE_ENVS.join(', ')}`)

    const port = Number(env.PORT || 4000)
    if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('PORT must be a whole number from 1 to 65535')

    const databaseUrl = env.DATABASE_URL
    if (!databaseUrl) {
        problems.push('DATABASE_URL is required (see .env.example)')
    } else {
        try {
        const { protocol } = new URL(databaseUrl)
        if (protocol !== 'postgres:' && protocol !== 'postgresql:') problems.push('DATABASE_URL must start with postgres://')
        } catch {
        // Deliberately do not print the value: it contains the password.
        problems.push('DATABASE_URL is not a valid connection string')
        }
    }

    const databaseSsl = (env.DATABASE_SSL || 'false').toLowerCase()
    if (!['true', 'false'].includes(databaseSsl)) problems.push('DATABASE_SSL must be true or false')

    const logLevel = env.LOG_LEVEL || (nodeEnv === 'test' ? 'silent' : 'info')
    if (!LOG_LEVELS.includes(logLevel)) problems.push(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(', ')}`)

    // Session lifetimes are PLACEHOLDERS until the office decides its security policy.
    const sessionIdleMinutes = Number(env.SESSION_IDLE_MINUTES || 30)
    if (!Number.isInteger(sessionIdleMinutes) || sessionIdleMinutes < 1 || sessionIdleMinutes > 1440) {
        problems.push('SESSION_IDLE_MINUTES must be a whole number from 1 to 1440')
    }
    const sessionMaxHours = Number(env.SESSION_MAX_HOURS || 12)
    if (!Number.isInteger(sessionMaxHours) || sessionMaxHours < 1 || sessionMaxHours > 168) {
        problems.push('SESSION_MAX_HOURS must be a whole number from 1 to 168')
    }

    // How many reverse proxies sit in front of the API (0 = none). Needed so req.ip is the real client.
    const trustProxy = Number(env.TRUST_PROXY || 0)
    if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 10) {
        problems.push('TRUST_PROXY must be a whole number from 0 to 10')
    }

    // Where invitation and reset links point (the frontend). Required in production: a wrong default
    // would send people to the wrong place.
    const appBaseUrlText = env.APP_BASE_URL || (nodeEnv === 'production' ? '' : 'http://localhost:5173')
    let appBaseUrl = ''
    if (!appBaseUrlText) {
        problems.push('APP_BASE_URL is required in production (the address of the frontend, e.g. https://appointments.example.gov.ph)')
    } else {
        try {
        const { protocol } = new URL(appBaseUrlText)
        if (protocol !== 'http:' && protocol !== 'https:') problems.push('APP_BASE_URL must start with http:// or https://')
        appBaseUrl = appBaseUrlText.replace(/\/+$/, '')
        } catch {
        problems.push('APP_BASE_URL is not a valid address')
        }
    }

    // DEVELOPMENT ONLY: print invitation and reset links in the server log (no email is sent yet).
    // A link in a log is a password in a log, so this can never be switched on in production.
    const devLogText = (env.DEV_LOG_ACCOUNT_LINKS || 'false').toLowerCase()
    if (!['true', 'false'].includes(devLogText)) problems.push('DEV_LOG_ACCOUNT_LINKS must be true or false')
    if (devLogText === 'true' && nodeEnv === 'production') problems.push('DEV_LOG_ACCOUNT_LINKS must not be enabled in production')

    // Link lifetimes are PLACEHOLDERS until the office decides its security policy.
    const invitationHours = Number(env.INVITATION_HOURS || 72)
    if (!Number.isInteger(invitationHours) || invitationHours < 1 || invitationHours > 720) {
        problems.push('INVITATION_HOURS must be a whole number from 1 to 720')
    }
    const resetLinkMinutes = Number(env.RESET_LINK_MINUTES || 60)
    if (!Number.isInteger(resetLinkMinutes) || resetLinkMinutes < 5 || resetLinkMinutes > 1440) {
        problems.push('RESET_LINK_MINUTES must be a whole number from 5 to 1440')
    }

    if (problems.length > 0) {
        throw new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`)
    }

    return {
        nodeEnv,
        port,
        databaseUrl,
        databaseSsl: databaseSsl === 'true',
        logLevel,
        sessionIdleMinutes,
        sessionMaxHours,
        trustProxy,
        appBaseUrl,
        devLogAccountLinks: devLogText === 'true',
        invitationHours,
        resetLinkMinutes,
    } 
}
