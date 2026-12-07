import { ApiError } from '../utils/ApiError.js'

// Answers "is the API up, and can it reach the database?"
// It reports only up/down: never connection strings or error text.
export async function getHealth(req, res) {
    try {
        await req.app.locals.pool.query('SELECT 1')
    } catch (error) {
        req.log.error({ err: error }, 'health check: database unreachable')
        throw new ApiError(503, 'service_unavailable', 'The service is temporarily unavailable.')
    }
    res.json({ status: 'ok', database: 'up' })
}
