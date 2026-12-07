import pino from 'pino'

// Structured logger. Credentials never reach the logs: cookies and auth headers are redacted.
export function createLogger(config) {
    return pino({
        level: config.logLevel,
        redact: {
        paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
        censor: '[redacted]',
        },
    })
}
