import pg from 'pg'
import pino from 'pino'

// Load .env (if present) so TEST_DATABASE_URL can live there. Real environment variables win.
try {
    process.loadEnvFile()
} catch {
  // no .env file: fine
}

export const silentLogger = pino({ level: 'error' }) //pino({ level: 'silent' })
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL

export function createTestPool(url = TEST_DATABASE_URL) {
    return new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 3000 })
}

// A pool that can never connect (port 1 is closed). The password is distinctive so tests
// can check that it never leaks into a response.
export const UNREACHABLE_URL = 'postgres://nobody:SuperSecretPw@127.0.0.1:1/nowhere'

// ---- Feature 1 helpers (need the migrated test database) ----
import { runMigrations } from '../src/db/migrate.js'
import { hashPassword } from '../src/utils/password.js'

export const DEFAULT_PASSWORD = 'correct-horse-battery'
let defaultHash
let userCounter = 0

export const ensureSchema = (pool) => runMigrations(pool)

// Inserts a user directly (bypassing the API). Email is unique per call.
export async function createUser(pool, { password = DEFAULT_PASSWORD, role = 'staff', isActive = true, permissions = [], hasPassword = true, email } = {}) {
  userCounter += 1
  const address = email ?? `user${userCounter}-${Math.random().toString(36).slice(2, 8)}@example.com`
  let hash = null
  if (hasPassword) {
    if (password === DEFAULT_PASSWORD) defaultHash ??= await hashPassword(DEFAULT_PASSWORD)
    hash = password === DEFAULT_PASSWORD ? defaultHash : await hashPassword(password)
  }
  const { rows } = await pool.query(
    `INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [`Test User ${userCounter}`, address, hash, role, isActive],
  )
  const id = rows[0].id
  for (const permission of permissions) {
    await pool.query('INSERT INTO user_permissions (user_id, permission) VALUES ($1, $2)', [id, permission])
  }
  return { id, email: address, password }
}

// Pulls the session token out of a Set-Cookie header.
export function sessionTokenFrom(response) {
  const header = (response.headers['set-cookie'] ?? []).find((cookie) => cookie.startsWith('vmasms_session='))
  return header ? header.split(';')[0].slice('vmasms_session='.length) : null
}

// ---- Feature 2 helpers ----
// The default scheduling settings created by migration 003 (placeholders, not office policy).
export const DEFAULT_SCHEDULING = {
    version: 1,
    policyStatus: 'placeholder',
    workingHours: [
      { label: 'Mon–Fri', daysOfWeek: [1, 2, 3, 4, 5], start: '08:00', end: '17:00' },
      { label: 'Sat–Sun', daysOfWeek: [0, 6], start: null, end: null },
    ],
    defaultDurationMinutes: 60,
    bufferMinutes: 0,
    requireReasonOnRejectCancel: true,
    emailOnDecision: true,
    sendAcknowledgement: true,
    retentionMonths: 24,
    unavailable: [],
}

// Puts the settings row back to the defaults (plus any overrides): tests must not depend on each other.
export async function resetSettings(pool, overrides = {}) {
  await pool.query(`UPDATE system_settings SET value = $1, updated_by = NULL WHERE key = 'scheduling'`, [
    JSON.stringify({ ...DEFAULT_SCHEDULING, ...overrides }),
  ])
}

// A confirmed (by default) appointment with its own request. start/end are ISO strings.
export async function createAppointmentRow(pool, { start, end, userId, status = 'confirmed' }) {
  const ref = `T2-${Math.random().toString(36).slice(2, 10)}`
  const request = await pool.query(
      `INSERT INTO appointment_requests (reference_number, source, requester_name, purpose, preferred_start_at, status)
      VALUES ($1, 'online', 'Test Person', 'Test purpose', $2, 'confirmed') RETURNING id`,
      [ref, start],
  )
  const appointment = await pool.query(
    `INSERT INTO appointments (request_id, start_at, end_at, status, confirmed_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [request.rows[0].id, start, end, status, userId],
  )
  return { id: appointment.rows[0].id, requestId: request.rows[0].id, referenceNumber: ref }
}

// ---- Feature 3 helpers ----
import { hashToken } from '../src/utils/tokens.js'

// A logger that keeps what it logs, so a test can read the invitation/reset link the server "delivers" in development.
export function capturingLogger() {
  const lines = []
  const stream = { write: (chunk) => lines.push(JSON.parse(chunk)) }
  return { logger: pino({ level: 'info' }, stream), lines }
}

// The raw token from the most recent "DEV ONLY" link line (optionally for one email).
export function lastLinkToken(lines, email) {
  const line = [...lines].reverse().find((entry) => entry.link && (!email || entry.email === email))
  return line ? new URL(line.link).searchParams.get('token') : null
}

// Inserts a link directly (only its hash is stored) and returns the raw token. expiresInMinutes may be negative (already expired).
export async function createAuthToken(pool, { userId, purpose = 'password_reset', expiresInMinutes = 60, used = false }) {
  const token = `test-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
  await pool.query(
    `INSERT INTO auth_tokens (user_id, purpose, token_hash, created_at, expires_at, used_at)
    VALUES ($1, $2, $3, now() - interval '1 day', now() + make_interval(mins => $4), $5)`,
    [userId, purpose, hashToken(token), expiresInMinutes, used ? new Date() : null],
  )
  return token
}
