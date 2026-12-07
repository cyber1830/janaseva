import pg from 'pg'

const { Pool } = pg

const namedParameters = (sql, params = []) => ({ text: sql, values: params })

export function createPostgresDb(connectionString) {
  const pool = new Pool({
    connectionString,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
  })

  return {
    async query(sql, params = []) {
      return pool.query(namedParameters(sql, params))
    },
    async one(sql, params = []) {
      const result = await pool.query(namedParameters(sql, params))
      return result.rows[0]
    },
    async many(sql, params = []) {
      const result = await pool.query(namedParameters(sql, params))
      return result.rows
    },
    async close() {
      await pool.end()
    },
    async transaction(callback) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const transactionDb = {
          query: (sql, params = []) => client.query(namedParameters(sql, params)),
          one: async (sql, params = []) => (await client.query(namedParameters(sql, params))).rows[0],
          many: async (sql, params = []) => (await client.query(namedParameters(sql, params))).rows,
        }
        const value = await callback(transactionDb)
        await client.query('COMMIT')
        return value
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
    },
  }
}
