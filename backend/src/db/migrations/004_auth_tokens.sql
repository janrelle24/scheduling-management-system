-- Feature 3: single-use links for invitations (a new account chooses its password) and password resets.
-- Only the SHA-256 hash of the link's token is stored, so a leaked database cannot be used to take over
-- an account. A token is spent by setting used_at; the "UPDATE ... WHERE used_at IS NULL" that does it
-- is atomic, so a link can never be used twice, even by two simultaneous requests.
CREATE TABLE auth_tokens (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose    varchar(30) NOT NULL,
    token_hash char(64)    NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT auth_tokens_purpose_valid CHECK (purpose IN ('invitation', 'password_reset')),
    CONSTRAINT auth_tokens_expiry_after_creation CHECK (expires_at > created_at)
);
CREATE INDEX auth_tokens_user_idx ON auth_tokens (user_id);
