// Creates the first administrator:   npm run create-admin
// The password is typed hidden (never shown, never in shell history, never in a file).
import readline from 'node:readline/promises'
import { Writable } from 'node:stream'
import { loadConfig } from '../src/config/env.js'
import { createPool } from '../src/db/pool.js'
import { createAdministrator } from '../src/services/bootstrap.service.js'

const interactive = Boolean(process.stdin.isTTY)

// Interactive: ask one question at a time (optionally hiding what is typed).
// Piped input (automation): read all lines up front.
let ask
let close = () => {}
if (interactive) {
    const output = new Writable({
        write(chunk, encoding, callback) {
        if (!this.muted) process.stdout.write(chunk, encoding)
        callback()
        },
    })
    const rl = readline.createInterface({ input: process.stdin, output, terminal: true })
    close = () => rl.close()
    ask = async (question, { hidden = false } = {}) => {
        output.muted = false
        process.stdout.write(question)
        output.muted = hidden
        const answer = await rl.question('')
        output.muted = false
        if (hidden) process.stdout.write('\n')
        return answer
    }
    } else {
    let text = ''
    for await (const chunk of process.stdin) text += chunk
    const lines = text.split(/\r?\n/)
    ask = async () => lines.shift() ?? ''
    }

    let pool
    try {
    const config = loadConfig()
    pool = createPool(config)

    console.log('Create the first administrator account.\n')
    const fullName = await ask('Full name: ')
    const email = await ask('Email: ')
    const password = await ask('Password (12 to 128 characters): ', { hidden: true })
    const confirm = await ask('Repeat password: ', { hidden: true })
    if (password !== confirm) throw new Error('The passwords do not match.')

    const admin = await createAdministrator(pool, { fullName, email, password })
    console.log(`\nCreated administrator ${admin.fullName} <${admin.email}>. You can now sign in.`)
    } catch (error) {
    const fields = error.details?.fieldErrors
    console.error(`\nCould not create the account: ${error.message}`)
    if (fields) for (const message of Object.values(fields)) console.error(` - ${message}`)
    process.exitCode = 1
    } finally {
    close()
    await pool?.end()
}
