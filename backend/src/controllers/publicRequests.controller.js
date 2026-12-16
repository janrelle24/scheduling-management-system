import { submitPublicRequest } from '../services/publicRequests.service.js'

// POST /api/v1/public/appointment-requests  (public)
export async function submit(req, res) {
    res.status(201).json(await submitPublicRequest({ pool: req.app.locals.pool, values: req.body, ip: req.ip }))
}
