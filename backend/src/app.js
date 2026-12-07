import express from 'express'
import pinoHttp from 'pino-http'
import { errorHandler } from './middleware/errorHandler.js'
import { notFound } from './middleware/notFound.js'
import routes from './routes/index.js'

// Builds the Express app. The pool and logger are passed in (not imported) so tests can
// give it a fake or deliberately broken database.
export function createApp({ pool, logger }) {
    const app = express()
    app.disable('x-powered-by')
    app.locals.pool = pool

    app.use(pinoHttp({ logger })) // logs each request and gives handlers req.log
    app.use(express.json({ limit: '100kb' }))

    app.use('/api/v1', routes)

    app.use(notFound)
    app.use(errorHandler) // must be last
    return app
}
