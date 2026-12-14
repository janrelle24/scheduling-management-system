// Responses about accounts and settings must never be served from a browser or proxy cache.
export function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store')
    next()
}
