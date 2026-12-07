import { ApiError } from '../utils/ApiError.js'

// Database connection problems: the service is temporarily unavailable, not "broken code".
const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', '57P01', '57P03'])

function toApiError(error) {
    if (error instanceof ApiError) return error

    // Errors raised by express.json() for bad requests
    if (error?.type === 'entity.parse.failed') {
        return new ApiError(400, 'invalid_json', 'The request body is not valid JSON.')
    }
    if (error?.type === 'entity.too.large') {
        return new ApiError(413, 'payload_too_large', 'The request body is too large.')
    }

    if (CONNECTION_ERROR_CODES.has(error?.code) || String(error?.code ?? '').startsWith('08')) {
        return new ApiError(503, 'service_unavailable', 'The service is temporarily unavailable. Please try again.')
    }

    // Anything else is unexpected. The client gets a generic message: no stack, no SQL, no paths.
    return new ApiError(500, 'server_error', 'Something went wrong.')
}

// Express recognises an error handler by its FOUR parameters; `next` must stay even if unused.
// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
    const apiError = toApiError(error)

    if (apiError.status >= 500) {
        // The real error goes to the server log only.
        req.log.error({ err: error }, 'request failed')
    }
    if (res.headersSent) return req.socket.destroy()

    res.status(apiError.status).json({
        status: apiError.status,
        code: apiError.code,
        message: apiError.message,
        details: apiError.details ?? null,
    })
}
