import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config/env.js'

describe('loadConfig', () => {
    const good = { DATABASE_URL: 'postgres://u:p@localhost:5432/db' }

    it('applies defaults', () => {
        expect(loadConfig(good)).toMatchObject({ port: 4000, nodeEnv: 'development', databaseSsl: false, logLevel: 'info' })
    })

    it('reads session and proxy settings, with placeholder defaults', () => {
        expect(loadConfig(good)).toMatchObject({ sessionIdleMinutes: 30, sessionMaxHours: 12, trustProxy: 0 })
        expect(loadConfig({ ...good, SESSION_IDLE_MINUTES: '15', SESSION_MAX_HOURS: '8', TRUST_PROXY: '1' })).toMatchObject({
            sessionIdleMinutes: 15,
            sessionMaxHours: 8,
            trustProxy: 1,
        })
    })
    
    it('rejects out-of-range session settings', () => {
        expect(() => loadConfig({ ...good, SESSION_IDLE_MINUTES: '0' })).toThrow(/SESSION_IDLE_MINUTES/)
        expect(() => loadConfig({ ...good, SESSION_MAX_HOURS: 'abc' })).toThrow(/SESSION_MAX_HOURS/)
        expect(() => loadConfig({ ...good, TRUST_PROXY: '-1' })).toThrow(/TRUST_PROXY/)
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
