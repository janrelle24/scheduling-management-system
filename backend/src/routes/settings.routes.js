import { Router } from 'express'
import * as settings from '../controllers/settings.controller.js'
import { requireAuth } from '../middleware/requireAuth.js'
import { requirePermission } from '../middleware/requirePermission.js'
import { validateBody } from '../middleware/validate.js'
import { settingsBodySchema } from '../validators/settings.validators.js'

export function createSettingsRoutes(){
    const router = Router()

    // Settings carry a version: never let a browser or proxy serve an old copy.
    // (Applied per route, not router.use: this router is mounted at '/', so a router-wide middleware would
    // also touch unrelated URLs.)
    const noStore = (req, res, next) => {
        res.set('Cache-Control', 'no-store')
        next()
    }
    // Order matters: who are you -> are you allowed -> is the body well-formed -> do the work.
    router.get('/admin/scheduling-settings', noStore, requireAuth, requirePermission('settings.manage'), settings.getSettings)
    router.patch(
        '/admin/scheduling-settings',
        noStore,
        requireAuth,
        requirePermission('settings.manage'),
        validateBody(settingsBodySchema),
        settings.updateSettings,
    )
    // PROPOSED endpoint (not in Phase 2): the few values every signed-in staff member needs.
    router.get('/scheduling-policy', noStore, requireAuth, settings.getPolicy)

    return router
}
