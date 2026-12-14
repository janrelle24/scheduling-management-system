import { Router } from 'express'
import * as users from '../controllers/users.controller.js'
import { noStore } from '../middleware/noStore.js'
import { requireAuth } from '../middleware/requireAuth.js'
import { requirePermission } from '../middleware/requirePermission.js'
import { validateBody } from '../middleware/validate.js'
import { createUserSchema, updateUserSchema } from '../validators/users.validators.js'

// Every account endpoint needs users.manage, checked HERE (the screen hiding buttons is only a courtesy).
export function createUsersRoutes() {
    const router = Router()
    const guard = [noStore, requireAuth, requirePermission('users.manage')]

    router.get('/', ...guard, users.list)
    router.get('/:id', ...guard, users.get)
    router.post('/', ...guard, validateBody(createUserSchema), users.create)
    router.patch('/:id', ...guard, validateBody(updateUserSchema), users.update)
    return router
}
