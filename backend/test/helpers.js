import pg from 'pg'
import pino from 'pino'

// Load .env (if present) so TEST_DATABASE_URL can live there. Real environment variables win.
try {
    process.loadEnvFile()
} catch {
  // no .env file: fine
}

export const silentLogger = pino({ level: 'silent' })
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL

export function createTestPool(url = TEST_DATABASE_URL) {
    return new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 3000 })
}

// A pool that can never connect (port 1 is closed). The password is distinctive so tests
// can check that it never leaks into a response.
export const UNREACHABLE_URL = 'postgres://nobody:SuperSecretPw@127.0.0.1:1/nowhere'
