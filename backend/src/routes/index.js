import { Router } from 'express'
import { createAuthRoutes } from './auth.routes.js'
import healthRoutes from './health.routes.js'
import { createPublicRequestsRoutes } from './publicRequests.routes.js'
import { createSettingsRoutes } from './settings.routes.js'
import { createUsersRoutes } from './users.routes.js'

// Every feature adds its router here. Everything is mounted under /api/v1 in app.js.
export function createRoutes(){
    const router = Router()
    router.use('/health', healthRoutes)
    router.use('/auth', createAuthRoutes())
    router.use('/users', createUsersRoutes())
    router.use('/public', createPublicRequestsRoutes())
    router.use('/', createSettingsRoutes())
    return router
}

