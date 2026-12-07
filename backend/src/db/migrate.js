import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadConfig } from '../config/env.js'
import { createPool } from './pool.js'

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')
const LOCK_KEY = 726001 // any fixed number: stops two migrate runs from overlapping

// Applies every .sql file in /migrations (in filename order) that has not run yet.
// Each file runs in its own transaction and is recorded in schema_migrations.
// Never edit a migration that has already been applied: add a new numbered file instead.
export async function runMigrations(pool, { dir = MIGRATIONS_DIR, log = () => {} } = {}) {
    const client = await pool.connect()
    const applied = []
    try {
        await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY])
        await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            filename   text PRIMARY KEY,
            applied_at timestamptz NOT NULL DEFAULT now()
        )`)
        const done = new Set((await client.query('SELECT filename FROM schema_migrations')).rows.map((r) => r.filename))
        const files = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort()

        for (const file of files) {
        if (done.has(file)) continue
        const sql = await readFile(path.join(dir, file), 'utf8')
        try {
            await client.query('BEGIN')
            await client.query(sql)
            await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file])
            await client.query('COMMIT')
        } catch (error) {
            await client.query('ROLLBACK')
            error.message = `Migration ${file} failed: ${error.message}`
            throw error
        }
        applied.push(file)
        log(`applied ${file}`)
        }
        return applied
    } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {})
        client.release()
    }
}

// Run directly with `npm run migrate`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const config = loadConfig()
    const pool = createPool(config)
    try {
        const applied = await runMigrations(pool, { log: (line) => console.log(line) })
        console.log(applied.length === 0 ? 'Database is up to date.' : `Done. Applied ${applied.length} migration(s).`)
    } catch (error) {
        console.error(error.message)
        process.exitCode = 1
    } finally {
        await pool.end()
    }
}
