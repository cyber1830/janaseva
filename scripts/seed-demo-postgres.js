import 'dotenv/config'
import crypto from 'node:crypto'
import pg from 'pg'

const { Pool } = pg
const district = process.env.DEMO_DISTRICT ?? 'Lucknow'
const definitions = [
  ['DEMO_FIELD', 'field_officer', 'Demo Field Officer'],
  ['DEMO_REVIEWER', 'reviewer', 'Demo Reviewing Officer'],
  ['DEMO_AUTHORITY', 'authority', 'Demo Authorized Officer'],
]
const now = () => new Date().toISOString()
const hash = (password, salt) => crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex')

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.')
if (definitions.some(([key]) => !process.env[`${key}_EMAIL`] || !process.env[`${key}_PASSWORD`])) {
  throw new Error('Set all DEMO_*_EMAIL and DEMO_*_PASSWORD values in .env first.')
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
try {
  const userIds = {}
  for (const [key, role, name] of definitions) {
    const email = process.env[`${key}_EMAIL`].trim().toLowerCase()
    let result = await pool.query('SELECT id FROM users WHERE email = $1', [email])
    let id = result.rows[0]?.id
    if (!id) {
      id = crypto.randomUUID()
      const salt = crypto.randomBytes(16).toString('hex')
      await pool.query(`INSERT INTO users (id,email,phone_number,full_name,district,district_verified,role,password_salt,password_hash,preferred_language,created_at)
        VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,'en',$9)`, [id, email, `+91${Math.floor(1000000000 + Math.random() * 8999999999)}`, name, district, role, salt, hash(process.env[`${key}_PASSWORD`], salt), now()])
    }
    userIds[role] = id
    console.log(`${role}: ${email}`)
  }
  const existing = await pool.query("SELECT id FROM applications WHERE case_number = 'DEMO-UPIC-001'")
  if (!existing.rows[0]) {
    const id = crypto.randomUUID(); const timestamp = now()
    const documents = [{ name: 'identity_proof', status: 'pending' }, { name: 'address_proof', status: 'pending' }, { name: 'self_declaration', status: 'pending' }]
    await pool.query(`INSERT INTO applications (id,case_number,district,applicant_name,village,purpose,annual_income,stage,status,documents_json,created_by,created_at,updated_at)
      VALUES ($1,'DEMO-UPIC-001',$2,'Demo Applicant','Demo Village','education',180000,0,'pending',$3,$4,$5,$5)`, [id, district, JSON.stringify(documents), userIds.field_officer, timestamp])
    await pool.query('INSERT INTO application_events (application_id,actor_id,kind,created_at) VALUES ($1,$2,$3,$4)', [id, userIds.field_officer, 'created', timestamp])
    console.log('Created DEMO-UPIC-001 in Supabase.')
  } else console.log('DEMO-UPIC-001 already exists; preserving its workflow state.')
} finally {
  await pool.end()
}
