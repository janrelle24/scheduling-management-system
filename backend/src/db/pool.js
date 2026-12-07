import pg from 'pg'

export function createPool(config, logger) {
    const pool = new pg.Pool({
        connectionString: config.databaseUrl,
        ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
        max: 10,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
    })

    pool.on('error', (error) => logger?.error({ err: error }, 'Unexpected error on idle database client'))
    return pool
}