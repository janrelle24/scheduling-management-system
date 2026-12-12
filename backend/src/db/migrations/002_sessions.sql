-- Server-side login sessions (Feature 1: authentication).
-- The browser holds a random token in an HttpOnly cookie; only its SHA-256 hash is stored here,
-- so a leaked database cannot be used to impersonate anyone.
CREATE TABLE sessions (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash   char(64)    NOT NULL UNIQUE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    -- Moves forward while the person is active; drives the idle timeout.
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    -- Absolute end of the session, no matter how active the person is.
    expires_at   timestamptz NOT NULL,
    CONSTRAINT sessions_expiry_after_creation CHECK (expires_at > created_at)
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
