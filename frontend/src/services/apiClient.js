// The one place that talks to the real backend. Services call apiRequest() instead of mockApi().
//
//  - Sends the sign-in cookie (credentials: 'include'). The cookie is HttpOnly: this code never sees
//    it, and nothing is stored in localStorage or sessionStorage.
//  - Sends X-Requested-With on every call: the backend requires it on POST/PUT/PATCH/DELETE
//    (CSRF protection).
//  - Turns every failure into the ApiError the screens already handle: { status, code, message, details }.
//  - { public: true } marks calls that work without signing in. For all OTHER calls a 401 means "your
//    session ended": the app signs out (the same single reaction the mock used).
import { ApiError } from './ApiError'
import { notifyUnauthorized } from './mockSession'

const BASE_URL = import.meta.env?.VITE_API_BASE_URL ?? '/api/v1'

export async function apiRequest(path, { method = 'GET', body, headers = {}, public: isPublic = false, signal } = {}) {
    let response
    try {
        response = await fetch(`${BASE_URL}${path}`, {
        method,
        credentials: 'include',
        headers: {
            Accept: 'application/json',
            'X-Requested-With': 'vmasms',
            ...(body !== undefined && { 'Content-Type': 'application/json' }),
            ...headers, //e.g. If-Match
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
        })
    } catch {
        // The server could not be reached at all (offline, server down, timed out).
        throw new ApiError(0, 'network_error', "We couldn't reach the server. Check your connection and try again.")
    }

    const text = await response.text()
    let data = null
    if (text) {
        try {
        data = JSON.parse(text)
        } catch {
        data = null // e.g. an HTML error page from a proxy: treated as a generic failure below
        }
    }

    if (!response.ok) {
        const error = new ApiError(
        response.status,
        data?.code ?? 'server_error',
        data?.message ?? 'Something went wrong.',
        data?.details ?? null,
        )
        // A 401 on a protected call means "you are no longer signed in". (A wrong password is a 401 on
        // a PUBLIC call, so it does not trigger this.)
        if (response.status === 401 && !isPublic) notifyUnauthorized()
        throw error
    }
    return data
}
