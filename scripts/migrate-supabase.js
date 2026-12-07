import 'dotenv/config'
import fs from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'

const databaseUrl = process.env.DATABASE_URL?.trim()
if (!databaseUrl) throw new Error('DATABASE_URL is required.')

const schema = await fs.readFile(path.resolve('server/db/schema.sql'), 'utf8')
const pool = new pg.Pool({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false } })
try {
  await pool.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'district_verified' AND data_type = 'boolean') THEN
      ALTER TABLE users ALTER COLUMN district_verified DROP DEFAULT;
      ALTER TABLE users ALTER COLUMN district_verified TYPE integer USING CASE WHEN district_verified THEN 1 ELSE 0 END;
      ALTER TABLE users ALTER COLUMN district_verified SET DEFAULT 0;
    END IF;
  END $$;`)
  await pool.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'applications' AND column_name = 'documents_json' AND data_type = 'jsonb') THEN
      ALTER TABLE applications ALTER COLUMN documents_json TYPE text USING documents_json::text;
    END IF;
  END $$;`)
  await pool.query(schema)
  console.log('Supabase PostgreSQL schema applied successfully.')
} finally {
  await pool.end()
}
