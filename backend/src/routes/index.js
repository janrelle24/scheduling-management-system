import { Router } from 'express'
import healthRoutes from './health.routes.js'

// Every feature adds its router here. Everything is mounted under /api/v1 in app.js.
const router = Router()
router.use('/health', healthRoutes)

export default router
