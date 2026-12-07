import 'dotenv/config'
import process from 'node:process'
import pg from 'pg'

const input = JSON.parse(await new Promise((resolve, reject) => {
  let data = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => { data += chunk })
  process.stdin.on('end', () => resolve(data))
  process.stdin.on('error', reject)
}))

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 })
try {
  const result = await pool.query({ text: input.text, values: input.values ?? [] })
  process.stdout.write(JSON.stringify({ rows: result.rows, rowCount: result.rowCount }))
} catch (error) {
  process.stderr.write(error.stack ?? String(error))
  process.exitCode = 1
} finally {
  await pool.end()
}
