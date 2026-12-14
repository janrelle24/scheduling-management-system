import cookieParser from 'cookie-parser'
import express from 'express'
import helmet from 'helmet'
import pinoHttp from 'pino-http'
import { requireCsrfHeader } from './middleware/csrf.js'
import { errorHandler } from './middleware/errorHandler.js'
import { notFound } from './middleware/notFound.js'
import { createRoutes } from './routes/index.js'

const DEFAULT_SETTINGS = { nodeEnv: 'development', sessionIdleMinutes: 30, sessionMaxHours: 12, trustProxy: 0,  appBaseUrl: 'http://localhost:5173',
    devLogAccountLinks: false,
    invitationHours: 72,
    resetLinkMinutes: 60,}

// Builds the Express app. The pool and logger are passed in (not imported) so tests can
// give it a fake or deliberately broken database.
export function createApp({ pool, logger, config = {} }) {
    const settings = { ...DEFAULT_SETTINGS, ...config}
    const app = express()
    app.disable('x-powered-by')
    app.set('trust proxy', settings.trustProxy)
    app.locals.pool = pool
    app.locals.config = settings

    app.use(helmet()) // standard security headers
    app.use(pinoHttp({ logger })) // logs each request and gives handlers req.log
    app.use(express.json({ limit: '100kb' }))
    app.use(cookieParser())

    app.use('/api/v1', requireCsrfHeader, createRoutes())

    app.use(notFound)
    app.use(errorHandler) // must be last
    return app
}
