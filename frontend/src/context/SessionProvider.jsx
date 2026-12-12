import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { SessionContext } from './sessionContext'
import { db } from '../data/store'
import { getCurrentUser, login, logout } from '../services/authService'
import { onUnauthorized, setMockActor } from '../services/mockSession'
import { hasPermission } from '../utils/permissions'


// The signed-in person comes from the BACKEND: POST /auth/login on sign-in and GET /auth/me when the
// page loads. The browser keeps the session in an HttpOnly cookie, so a refresh does NOT sign you out.
// This component only remembers who the server said is signed in. It decides nothing about security:
// the backend checks the cookie and the permissions on every request.
//
// DEV ONLY: the panel at the bottom of the screen can still "jump" to a simulated account (signInAs).
// That creates no server session, so it lasts only until the page is refreshed.
const toSessionUser = ({ id, fullName, email, role, permissions }) => ({ id, fullName, email, role, permissions })

function SessionProvider({ children }){
    const navigate = useNavigate()
    const [user, setUser] = useState(null) // the app starts signed out until /auth/me answers
    const [ready, setReady] = useState(false) // false while we ask the server who is signed in
    const [fromServer, setFromServer] = useState(false) // false only for a DEV-panel simulated account
    // The same value as userId, readable at once. Lets a late 401 know the person already signed out.
    const userIdRef = useRef(null)

    const setSession = useCallback((nextUser, { server = true } = {}) => {
        userIdRef.current = nextUser?.id ?? null
        setUser(nextUser)
        setFromServer(Boolean(nextUser) && server)
    }, [])

    // On page load: ask the server whether the cookie is still a valid session.
    // Whatever the answer (signed in, signed out, server unreachable) the app then renders.
    useEffect(() => {
        let cancelled = false
        getCurrentUser()
        .then(({ user: restored }) => {
            if (!cancelled) setSession(restored)
        })
        .catch(() => {}) // not signed in (401) or server unreachable: stay signed out
        .finally(() => {
            if (!cancelled) setReady(true)
        })
        return () => {
        cancelled = true
        }
    }, [setSession])

    // POST /auth/login. Throws the service's error (401 invalid_credentials, 422) for the screen to show.
    const signIn = useCallback(
        async (email, password) => {
            const { user } = await login({ email, password })
            setSession(user)
        },
        [setSession],
    )
    // DEV panel only: become a simulated account with no password and no server session.
    const signInAs = useCallback(
        (id) => {
        const mock = db.users.find((candidate) => candidate.id === id && candidate.isActive)
        setSession(mock ? toSessionUser(mock) : null, { server: false })
        },
        [setSession],
    )

    // Ends the session and shows the "signed out" screen. startTransition keeps "signed out"
  // and "go to /signed-out" in one render, so the staff layout does not bounce you to /sign-in first.
    const signOut = useCallback(() => {
        userIdRef.current = null
        logout().catch(() => {}) // tell the server to end the session; nothing to wait for
        startTransition(() => {
        setUser(null)
        setFromServer(false)
        navigate('/signed-out')
        })
    }, [navigate])

    // Any 401 on a protected call means the session ended on the server (timeout).
    useEffect(
        () =>
        onUnauthorized(() => {
            if (!userIdRef.current) return // the person already signed out on purpose
            userIdRef.current = null
            startTransition(() => {
                setUser(null)
                setFromServer(false)
                navigate('/signed-out?reason=timeout')
            })
        }),
        [navigate],
    )

    // After an administrator edits their OWN account: re-read it (GET /auth/me; a simulated DEV account is
    // re-read from the mock data).
    const refreshSession = useCallback(async () => {
        const simulated = db.users.find((candidate) => candidate.id === userIdRef.current)
        if (simulated && !fromServer) {
        setSession(toSessionUser(simulated), { server: false })
        return
        }
        try {
        const { user: fresh } = await getCurrentUser()
        setSession(fresh)
        } catch {
        // A 401 here is handled elsewhere; a network error leaves the current account as it is.
        }
    }, [fromServer, setSession])

    const value = useMemo(
        () => ({
            user,
            can: (permission) => hasPermission(user, permission),
            signIn,
            signInAs,
            signOut,
            refreshSession,
        }),
        [user, signIn, signInAs, signOut, refreshSession],
    )

    // Tells the mock services who is "signed in", like the sign-in token will for the real API.
    useEffect(() => {
        setMockActor(user, { fromServer})
    }, [user, fromServer])

    // Briefly, while we ask the server who is signed in, so a refresh on /requests/123 stays on that page.
    if (!ready) {
        return (
        <div role="status" className="grid min-h-screen place-items-center bg-page text-ink">
            Loading…
        </div>
        )
    }

    return <SessionContext value={value}>{children}</SessionContext>
}
export default SessionProvider
