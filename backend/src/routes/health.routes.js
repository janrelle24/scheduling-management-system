import { Router } from 'express'
import { getHealth } from '../controllers/health.controller.js'

const router = Router()
router.get('/', getHealth) // GET /api/v1/health (public)

export default router
