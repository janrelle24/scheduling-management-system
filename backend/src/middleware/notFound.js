import { ApiError } from '../utils/ApiError.js'

// Runs only if no route matched.
export function notFound(req, res, next) {
    next(new ApiError(404, 'not_found', 'The requested resource was not found.'))
}
