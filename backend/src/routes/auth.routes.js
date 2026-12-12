import { Router } from 'express'
import * as auth from '../controllers/auth.controller.js'
import { requireAuth } from '../middleware/requireAuth.js'
import { createLoginLimiters } from '../middleware/rateLimit.js'
import { validateBody } from '../middleware/validate.js'
import { loginSchema } from '../validators/auth.validators.js'

// A factory so every app instance gets its own rate-limit counters.
export function createAuthRoutes() {
    const router = Router()

    // Never let a browser or proxy cache anything about who is signed in.
    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store')
        next()
    })

    // Order matters: rate limits first, then validation, then the controller.
    router.post('/login', ...createLoginLimiters(), validateBody(loginSchema), auth.login) // public
    router.post('/logout', auth.logout) // public: idempotent
    router.get('/me', requireAuth, auth.me) // signed in

    return router
}