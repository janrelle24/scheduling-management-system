import { SESSION_COOKIE, sessionCookieOptions } from '../config/session.js'
import * as authService from '../services/auth.service.js'
import * as recovery from '../services/recovery.service.js'

//Controllers only translate HTTP <-> service calls. The rules live in the service.

// POST /api/v1/auth/login
export async function login(req, res) {
    const { pool, config } = req.app.locals
    const { token, user } = await authService.login({
        pool,
        config,
        email: req.body.email,
        password: req.body.password,
        ip: req.ip,
        previousToken: req.cookies?.[SESSION_COOKIE],
        log: req.log,
    })
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions(config)) // no maxAge: a "session cookie"; the server decides the real expiry
    res.json({ user })
}

// POST /api/v1/auth/logout  (safe to call even when not signed in)
export async function logout(req, res) {
    const { pool, config } = req.app.locals
    await authService.logout({ pool, token: req.cookies?.[SESSION_COOKIE] })
    res.clearCookie(SESSION_COOKIE, sessionCookieOptions(config))
    res.json({ ok: true })
}

// GET /api/v1/auth/me  (requireAuth already loaded req.user)
export function me(req, res) {
    res.json({ user: req.user })
}

// POST /api/v1/auth/forgot-password  { email }: ALWAYS the same answer (it must not reveal which accounts exist)
export async function forgotPassword(req, res) {
    const { pool, config } = req.app.locals
    await recovery.requestPasswordReset({ pool, config, email: req.body.email, log: req.log })
    res.json({ ok: true })
}

  // POST /api/v1/auth/check-reset-token  { token } -> { valid }
export async function checkResetToken(req, res) {
    res.json({ valid: await recovery.isResetTokenValid({ pool: req.app.locals.pool, token: req.body.token }) })
}

  // POST /api/v1/auth/reset-password  { token, newPassword } -> { ok: true }
export async function resetPassword(req, res) {
    await recovery.resetPassword({ pool: req.app.locals.pool, token: req.body.token, newPassword: req.body.newPassword, ip: req.ip })
    res.json({ ok: true })
}