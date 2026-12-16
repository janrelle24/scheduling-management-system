import { ipKeyGenerator, rateLimit } from 'express-rate-limit'
import { ApiError } from '../utils/ApiError.js'

// PLACEHOLDER policy until the office decides (see the open question in the frontend docs).
export const LOGIN_LIMITS = { windowMs: 15 * 60 * 1000, perEmail: 5, perIp: 20 }

function tooManyAttempts(req, res, next) {
    const resetTime = req.rateLimit?.resetTime
    const seconds = resetTime ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000)) : 60
    res.set('Retry-After', String(seconds))
    next(new ApiError(429, 'too_many_requests', 'Too many attempts. Please wait a few minutes and try again.'))
}

// Two brakes on password guessing. Only FAILED attempts count (skipSuccessfulRequests), so a
// busy office sharing one IP address is not locked out by its own successful sign-ins.
//  - per email: stops someone hammering one account. It is a TEMPORARY throttle, not a permanent
//    lockout, so an attacker cannot lock a staff member out for good. While it is active even the
//    correct password is refused. It applies to any email text, so it reveals nothing.
//  - per IP: stops one machine trying many accounts.
// Counters live in memory: they reset on restart and are not shared between servers. Fine for one
// instance; several instances would need a shared store.
// A factory, so each app (and each test) gets fresh counters.
export function createLoginLimiters(limits = LOGIN_LIMITS) {
    const common = {
        windowMs: limits.windowMs,
        skipSuccessfulRequests: true,
        standardHeaders: false,
        legacyHeaders: false,
        handler: tooManyAttempts,
    }
    const perEmail = rateLimit({
        ...common,
        limit: limits.perEmail,
        keyGenerator: (req) => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 255) : ''
        return email ? `email:${email}` : `ip:${ipKeyGenerator(req.ip)}`
        },
    })
    const perIp = rateLimit({
        ...common,
        limit: limits.perIp,
        keyGenerator: (req) => ipKeyGenerator(req.ip),
    })
    return [perIp, perEmail]
}

// PLACEHOLDER policy, like the login limits. Unlike login, EVERY request counts here: the answer is always "ok",
// so there is no "failed attempt" to count.
export const RECOVERY_LIMITS = {
    forgotPerEmail: { windowMs: 60 * 60 * 1000, limit: 3 },
    forgotPerIp: { windowMs: 15 * 60 * 1000, limit: 10 },
    tokenPerIp: { windowMs: 15 * 60 * 1000, limit: 20 },
}

  // Brakes for the public recovery endpoints. A factory, so each app (and each test) has fresh counters.
  //  - forgotPassword: per IP, and per email text (any text: it reveals nothing about which accounts exist)
  //  - token: per IP, for checking and using a link
export function createRecoveryLimiters(limits = RECOVERY_LIMITS) {
    const base = { standardHeaders: false, legacyHeaders: false, handler: tooManyAttempts }
    const ipKey = (req) => ipKeyGenerator(req.ip)
    return {
        forgotPassword: [
            rateLimit({ ...base, ...limits.forgotPerIp, keyGenerator: ipKey }),
            rateLimit({
            ...base,
            ...limits.forgotPerEmail,
            keyGenerator: (req) => {
                const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 255) : ''
                return email ? `email:${email}` : `ip:${ipKeyGenerator(req.ip)}`
            },
            }),
        ],
        token: rateLimit({ ...base, ...limits.tokenPerIp, keyGenerator: ipKey }),
    }
}

// PLACEHOLDER policy until the office decides. Every request counts (even a refused one: it still costs work).
//  - per IP: generous, because many people on a mobile network can share ONE public IP address
//  - per email and per phone: the important brake. The form sends an acknowledgement to the address it is given, so
//    without this anyone could flood a third person's inbox. (CAPTCHA is a separate, later decision.)
export const PUBLIC_REQUEST_LIMITS = {
    perIp: { windowMs: 15 * 60 * 1000, limit: 10 },
    perContact: { windowMs: 60 * 60 * 1000, limit: 3 },
}

    const emailKey = (req) => (typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 255) : '')
    const phoneKey = (req) => (typeof req.body?.phone === 'string' ? req.body.phone.replace(/\D/g, '').slice(0, 20) : '')

  // A factory, so each app (and each test) has fresh counters.
export function createPublicRequestLimiters(limits = PUBLIC_REQUEST_LIMITS) {
    const base = { standardHeaders: false, legacyHeaders: false, handler: tooManyAttempts }
    return [
        rateLimit({ ...base, ...limits.perIp, keyGenerator: (req) => ipKeyGenerator(req.ip) }),
        // A limiter only applies when the request carries that kind of contact detail.
        rateLimit({ ...base, ...limits.perContact, skip: (req) => !emailKey(req), keyGenerator: (req) => `email:${emailKey(req)}` }),
        rateLimit({ ...base, ...limits.perContact, skip: (req) => phoneKey(req).length < 7, keyGenerator: (req) => `phone:${phoneKey(req)}` }),
    ]
}