-- VMASMS initial schema (Phase 2 design + approved additions).
-- Timestamps are TIMESTAMPTZ (stored as absolute instants). The office timezone,
-- Asia/Manila, is applied when converting to/from calendar days, never assumed from the
-- connection's session setting.

-- Needed so the exclusion constraint below can mix uuid/range logic with GiST indexes.
-- (btree_gist ships with PostgreSQL; it is a "trusted" extension, so the database owner can create it.)
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- Helper functions and triggers
-- ---------------------------------------------------------------------------

-- Keeps updated_at correct no matter which query changed the row.
CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The audit trail is append-only (UC-10). In production the application's database role
-- should also be granted INSERT and SELECT only on audit_logs; this trigger is the
-- safety net that works for every role, including during development.
CREATE FUNCTION forbid_audit_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- users: staff and administrator accounts (requesters have no account)
-- ---------------------------------------------------------------------------
CREATE TABLE users (
    id            uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name     varchar(150) NOT NULL,
    email         varchar(255) NOT NULL,
    -- NULL until the person accepts their invitation: such an account cannot sign in.
    password_hash text,
    role          varchar(30)  NOT NULL,
    is_active     boolean      NOT NULL DEFAULT true,
    created_at    timestamptz  NOT NULL DEFAULT now(),
    updated_at    timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT users_role_valid CHECK (role IN ('staff', 'administrator')),
    CONSTRAINT users_full_name_not_blank CHECK (btrim(full_name) <> ''),
    CONSTRAINT users_email_not_blank CHECK (btrim(email) <> '')
);
-- Case-insensitive uniqueness: Maria@x.com and maria@x.com are the same login.
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- user_permissions: what each account may do (finer than the two roles)
-- ---------------------------------------------------------------------------
CREATE TABLE user_permissions (
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    permission varchar(60) NOT NULL,
    PRIMARY KEY (user_id, permission),
    CONSTRAINT user_permissions_valid CHECK (permission IN (
        'requests.view', 'requests.create',
        'appointments.view', 'appointments.approve', 'appointments.reject',
        'appointments.cancel', 'appointments.reschedule', 'appointments.complete',
        'reports.view', 'reports.export',
        'settings.manage', 'audit_logs.view', 'email_notifications.view', 'users.manage'
  ))
);

-- ---------------------------------------------------------------------------
-- appointment_requests: every request, from the public form or entered by staff
-- ---------------------------------------------------------------------------
CREATE TABLE appointment_requests (
    id                 uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    reference_number   varchar(30)  NOT NULL UNIQUE,
    source             varchar(20)  NOT NULL,
    requester_name     varchar(150) NOT NULL,
    requester_email    varchar(255),
    requester_phone    varchar(30),
    purpose            text         NOT NULL,
    preferred_start_at timestamptz  NOT NULL,
    preferred_end_at   timestamptz,
    -- Staff-only notes. Must never appear in public responses or requester emails.
    internal_notes     text,
    status             varchar(20)  NOT NULL DEFAULT 'pending',
    encoded_by         uuid         REFERENCES users (id),
    created_at         timestamptz  NOT NULL DEFAULT now(),
    updated_at         timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT requests_source_valid CHECK (source IN ('online', 'in_person')),
    CONSTRAINT requests_status_valid CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled')),
    CONSTRAINT requests_time_range CHECK (preferred_end_at IS NULL OR preferred_end_at > preferred_start_at),
    CONSTRAINT requests_notes_length CHECK (internal_notes IS NULL OR char_length(internal_notes) <= 1000),
    -- In-person requests record who encoded them; online requests have no staff encoder.
    CONSTRAINT requests_source_encoder CHECK (
        (source = 'in_person' AND encoded_by IS NOT NULL) OR (source = 'online' AND encoded_by IS NULL)
    )
);
CREATE INDEX requests_status_created_idx ON appointment_requests (status, created_at);
CREATE INDEX requests_preferred_start_idx ON appointment_requests (preferred_start_at);
CREATE INDEX requests_status_preferred_idx ON appointment_requests (status, preferred_start_at);

CREATE TRIGGER requests_set_updated_at BEFORE UPDATE ON appointment_requests
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- appointments: confirmed schedule entries (one per approved request)
-- ---------------------------------------------------------------------------
CREATE TABLE appointments (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id   uuid        NOT NULL UNIQUE REFERENCES appointment_requests (id),
    start_at     timestamptz NOT NULL,
    end_at       timestamptz NOT NULL,
    status       varchar(20) NOT NULL DEFAULT 'confirmed',
    confirmed_by uuid        NOT NULL REFERENCES users (id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT appointments_status_valid CHECK (status IN ('confirmed', 'cancelled', 'completed')),
    CONSTRAINT appointments_time_range CHECK (end_at > start_at),
    -- The final safety net against double-booking the single Vice Mayor calendar.
    -- Half-open ranges '[)': 9-10 and 10-11 do not overlap; 9-10 and 9:30-10:30 do.
    -- Only confirmed appointments block time (BR-006): cancelled/completed ones do not.
    CONSTRAINT no_overlapping_active_appointments EXCLUDE USING gist (
        tstzrange(start_at, end_at, '[)') WITH &&
    ) WHERE (status = 'confirmed')
);
CREATE INDEX appointments_status_start_idx ON appointments (status, start_at);

CREATE TRIGGER appointments_set_updated_at BEFORE UPDATE ON appointments
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- appointment_status_history: every status change (written in the same transaction)
-- ---------------------------------------------------------------------------
CREATE TABLE appointment_status_history (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id     uuid        REFERENCES appointment_requests (id),
    appointment_id uuid        REFERENCES appointments (id),
    -- NULL for the first entry of a request (null -> pending).
    old_status     varchar(20),
    new_status     varchar(20) NOT NULL,
    -- NULL for system-generated events and online submissions.
    changed_by     uuid        REFERENCES users (id),
    reason         text,
    changed_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT history_has_subject CHECK (request_id IS NOT NULL OR appointment_id IS NOT NULL),
    CONSTRAINT history_old_status_valid CHECK (
        old_status IS NULL OR old_status IN ('pending', 'confirmed', 'rejected', 'cancelled', 'completed')
    ),
    CONSTRAINT history_new_status_valid CHECK (
        new_status IN ('pending', 'confirmed', 'rejected', 'cancelled', 'completed')
    )
);
CREATE INDEX history_request_idx ON appointment_status_history (request_id, changed_at);
CREATE INDEX history_appointment_idx ON appointment_status_history (appointment_id, changed_at);

-- ---------------------------------------------------------------------------
-- email_notifications: outbox for emails (delivery and retry tracking)
-- ---------------------------------------------------------------------------
CREATE TABLE email_notifications (
    id              uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id      uuid         REFERENCES appointment_requests (id),
    appointment_id  uuid         REFERENCES appointments (id),
    recipient_email varchar(255) NOT NULL,
    template_key    varchar(60)  NOT NULL,
    status          varchar(20)  NOT NULL DEFAULT 'queued',
    attempt_count   integer      NOT NULL DEFAULT 0,
    -- Sanitized error text only: never credentials or provider secrets.
    last_error      text,
    next_attempt_at timestamptz,
    created_at      timestamptz  NOT NULL DEFAULT now(),
    sent_at         timestamptz,
    CONSTRAINT email_status_valid CHECK (status IN ('queued', 'sent', 'failed')),
    CONSTRAINT email_attempts_nonnegative CHECK (attempt_count >= 0)
);
CREATE INDEX email_status_next_attempt_idx ON email_notifications (status, next_attempt_at);

-- ---------------------------------------------------------------------------
-- audit_logs: append-only record of important actions
-- ---------------------------------------------------------------------------
CREATE TABLE audit_logs (
    id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    -- NULL for anonymous or system events (e.g. a failed sign-in for an unknown account).
    user_id     uuid         REFERENCES users (id),
    action      varchar(100) NOT NULL,
    entity_type varchar(50),
    entity_id   uuid,
    -- Limited structured details. Never passwords, tokens or unnecessary personal data.
    details     jsonb        NOT NULL DEFAULT '{}'::jsonb,
    ip_address  inet,
    created_at  timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity_idx ON audit_logs (entity_type, entity_id, created_at);
CREATE INDEX audit_created_idx ON audit_logs (created_at DESC);

CREATE TRIGGER audit_logs_no_update_delete BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION forbid_audit_change();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION forbid_audit_change();

-- ---------------------------------------------------------------------------
-- system_settings: configurable scheduling and system settings (key/value JSON)
-- ---------------------------------------------------------------------------
CREATE TABLE system_settings (
    key        varchar(100) PRIMARY KEY,
    value      jsonb        NOT NULL,
    updated_by uuid         REFERENCES users (id),
    updated_at timestamptz  NOT NULL DEFAULT now()
);

CREATE TRIGGER system_settings_set_updated_at BEFORE UPDATE ON system_settings
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
