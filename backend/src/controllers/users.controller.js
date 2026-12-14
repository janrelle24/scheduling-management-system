import * as usersService from '../services/users.service.js'

// GET /api/v1/users
export async function list(req, res) {
    res.json(await usersService.listUsers(req.app.locals.pool))
}

// GET /api/v1/users/:id
export async function get(req, res) {
    res.json(await usersService.getUser(req.app.locals.pool, req.params.id))
}

// POST /api/v1/users
export async function create(req, res) {
    const { pool, config } = req.app.locals
    const result = await usersService.createUser({ pool, config, actor: req.user, values: req.body, ip: req.ip, log: req.log })
    res.status(201).json(result)
}

// PATCH /api/v1/users/:id
export async function update(req, res) {
    res.json(await usersService.updateUser({ pool: req.app.locals.pool, actor: req.user, id: req.params.id, values: req.body, ip: req.ip }))
}
