import { createApp } from './src/app.js'
import { loadConfig } from './src/config/env.js'
import { createLogger } from './src/config/logger.js'
import { createPool } from './src/db/pool.js'

let config
try {
    config = loadConfig()
} catch (error) {
    console.error(error.message)
    process.exit(1)
}

const logger = createLogger(config)
const pool = createPool(config, logger)
const app = createApp({ pool, logger })

// Report database status at startup, but still start: /health will show the live state.
pool
    .query('SELECT 1')
    .then(() => logger.info('database connection OK'))
    .catch((error) => logger.warn({ err: error }, 'database is not reachable yet'))

const server = app.listen(config.port, () => {
    logger.info(`VMASMS API listening on port ${config.port} (${config.nodeEnv})`)
})

// Finish in-flight requests, then close the pool, when the process is asked to stop.
function shutdown(signal) {
    logger.info(`${signal} received, shutting down`)
    const forceExit = setTimeout(() => process.exit(1), 10_000)
    forceExit.unref()
    server.close(async () => {
        await pool.end()
        process.exit(0)
    })
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
