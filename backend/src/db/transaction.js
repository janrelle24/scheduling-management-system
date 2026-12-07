// Runs `work(client)` inside one database transaction: everything succeeds together or
// nothing is saved. Used for operations such as approving a request (appointment + status
// history + audit entry must all be saved, or none of them).
//
//   const result = await withTransaction(pool, async (client) => {
//     await client.query('INSERT ...', [param])   // always use the SAME client inside
//     return something
//   })
export async function withTransaction(pool, work) {
    const client = await pool.connect()
    try {
        await client.query('BEGIN')
        const result = await work(client)
        await client.query('COMMIT')
        return result
    } catch (error) {
        try {
            await client.query('ROLLBACK')
        } catch {
            // The original error is the one worth reporting.
        }
        throw error
    } finally {
        client.release()
    }
}
