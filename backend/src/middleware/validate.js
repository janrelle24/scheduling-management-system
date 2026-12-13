import { ApiError } from '../utils/ApiError.js'

// Checks req.body against a zod schema. On failure: 422 validation_failed with
// details.fieldErrors = { fieldName: 'message' }: the shape the frontend forms already show.
// forms already show.
// On success req.body is replaced by the cleaned data (unknown fields removed, strings trimmed).
export function validateBody(schema) {
    return function validate(req, res, next) {
        const result = schema.safeParse(req.body ?? {})
        if (!result.success) {
            const fieldErrors = {}
            for (const issue of result.error.issues) {
                const field = issue.path[0] === undefined ? '_form' : issue.path.join('.')
                fieldErrors[field] ??= issue.message // first problem per field
            }
            throw new ApiError(422, 'validation_failed', 'Please correct the highlighted fields.', { fieldErrors })
        }
        req.body = result.data
        next()
    }
}
