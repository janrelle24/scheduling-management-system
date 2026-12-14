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

    it('reads account-link settings, with development defaults', () => {
        expect(loadConfig(good)).toMatchObject({
            appBaseUrl: 'http://localhost:5173',
            devLogAccountLinks: false,
            invitationHours: 72,
            resetLinkMinutes: 60,
        })
        expect(
            loadConfig({ ...good, APP_BASE_URL: 'https://appointments.example.gov.ph/', DEV_LOG_ACCOUNT_LINKS: 'true', INVITATION_HOURS: '24', RESET_LINK_MINUTES: '30' }),
        ).toMatchObject({ appBaseUrl: 'https://appointments.example.gov.ph', devLogAccountLinks: true, invitationHours: 24, resetLinkMinutes: 30 })
    })

    it('production must set APP_BASE_URL and can never print account links in the log', () => {
        expect(() => loadConfig({ ...good, NODE_ENV: 'production' })).toThrow(/APP_BASE_URL is required in production/)
        expect(() => loadConfig({ ...good, NODE_ENV: 'production', APP_BASE_URL: 'https://x.example', DEV_LOG_ACCOUNT_LINKS: 'true' })).toThrow(
            /DEV_LOG_ACCOUNT_LINKS must not be enabled in production/,
        )
        expect(loadConfig({ ...good, NODE_ENV: 'production', APP_BASE_URL: 'https://x.example' }).devLogAccountLinks).toBe(false)
    })

    it('rejects bad account-link settings', () => {
        expect(() => loadConfig({ ...good, APP_BASE_URL: 'ftp://x' })).toThrow(/APP_BASE_URL must start with/)
        expect(() => loadConfig({ ...good, APP_BASE_URL: 'not a url' })).toThrow(/APP_BASE_URL is not a valid address/)
        expect(() => loadConfig({ ...good, DEV_LOG_ACCOUNT_LINKS: 'maybe' })).toThrow(/DEV_LOG_ACCOUNT_LINKS/)
        expect(() => loadConfig({ ...good, INVITATION_HOURS: '0' })).toThrow(/INVITATION_HOURS/)
        expect(() => loadConfig({ ...good, RESET_LINK_MINUTES: '1' })).toThrow(/RESET_LINK_MINUTES/)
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
