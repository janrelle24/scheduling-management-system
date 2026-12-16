import { Router } from 'express'
import * as publicRequests from '../controllers/publicRequests.controller.js'
import { noStore } from '../middleware/noStore.js'
import { createPublicRequestLimiters } from '../middleware/rateLimit.js'
import { validateBody } from '../middleware/validate.js'
import { publicRequestSchema } from '../validators/requests.validators.js'

// Mounted at /public. Nothing here needs a session: it is the form anyone can use.
export function createPublicRequestsRoutes() {
    const router = Router()
    // Order matters: brakes first (they cost almost nothing), then the shape check, then the work.
    router.post('/appointment-requests', noStore, ...createPublicRequestLimiters(), validateBody(publicRequestSchema), publicRequests.submit)
    return router
}
