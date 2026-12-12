import { ApiError } from '../utils/ApiError.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
export const CSRF_HEADER = 'x-requested-with'
export const CSRF_VALUE = 'vmasms'

// CSRF = another website making your browser send a request with your cookie.
// A page on another site cannot add a custom header without a CORS "preflight" that this API
// refuses, so requiring one on every state-changing request blocks forged requests.
// (The cookie's SameSite=Lax setting is the second layer.)
export function requireCsrfHeader(req, res, next){
    if(SAFE_METHODS.has(req.method)) return next()
    if(req.get(CSRF_HEADER) !== CSRF_VALUE) {
        throw new ApiError(403, 'csrf_failed', 'This request was blocked for security. Reload the page and try again.')
    }
    return next()
}
