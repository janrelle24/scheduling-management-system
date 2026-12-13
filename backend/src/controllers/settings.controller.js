import * as settingsService from '../services/settings.service.js'

// GET /api/v1/admin/scheduling-settings  (settings.manage)
export async function getSettings(req, res) {
    res.json(await settingsService.getSettings(req.app.locals.pool))
}

// PATCH /api/v1/admin/scheduling-settings  (settings.manage; If-Match header = the version being edited)
export async function updateSettings(req, res) {
    res.json(
        await settingsService.updateSettings({
        pool: req.app.locals.pool,
        actor: req.user,
        values: req.body,
        ifMatch: req.get('if-match'),
        ip: req.ip,
        }),
    )
}

// GET /api/v1/scheduling-policy  (any signed-in user)
export async function getPolicy(req, res) {
    res.json(await settingsService.getPolicy(req.app.locals.pool))
}
