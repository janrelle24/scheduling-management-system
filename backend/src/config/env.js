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

    if (problems.length > 0) {
        throw new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`)
    }

    return { nodeEnv, port, databaseUrl, databaseSsl: databaseSsl === 'true', logLevel }
}
