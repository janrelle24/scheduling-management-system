import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config/env.js'

describe('loadConfig', () => {
    const good = { DATABASE_URL: 'postgres://u:p@localhost:5432/db' }

    it('applies defaults', () => {
        expect(loadConfig(good)).toMatchObject({ port: 4000, nodeEnv: 'development', databaseSsl: false, logLevel: 'info' })
    })

    it('fails fast when DATABASE_URL is missing', () => {
        expect(() => loadConfig({})).toThrow(/DATABASE_URL is required/)
    })

    it('reports every problem and never prints the connection string', () => {
        const bad = { DATABASE_URL: 'not a url with password hunter2', PORT: 'abc', LOG_LEVEL: 'loud' }
        expect(() => loadConfig(bad)).toThrow(/PORT[\s\S]*DATABASE_URL|DATABASE_URL[\s\S]*PORT/)
        try {
        loadConfig(bad)
        } catch (error) {
        expect(error.message).not.toContain('hunter2')
        }
    })
})
