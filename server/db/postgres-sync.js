import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const worker = path.join(moduleDirectory, 'postgres-worker.js')

function postgresSql(sql) {
  let index = 0
  return sql
    .replace(/COLLATE\s+NOCASE/gi, '')
    .replace(/\?/g, () => `$${++index}`)
}

function execute(sql, values = []) {
  const result = spawnSync(process.execPath, [worker], {
    input: JSON.stringify({ text: postgresSql(sql), values }),
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(result.stderr || 'PostgreSQL query failed.')
  return JSON.parse(result.stdout || '{"rows":[],"rowCount":0}')
}

export function createPostgresSyncDatabase() {
  return {
    exec(sql) {
      if (/^\s*PRAGMA/i.test(sql)) return
      execute(sql)
    },
    prepare(sql) {
      return {
        get: (...values) => execute(sql, values).rows[0],
        all: (...values) => execute(sql, values).rows,
        run: (...values) => execute(sql, values),
      }
    },
    close() {},
  }
}
