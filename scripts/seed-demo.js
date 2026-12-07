import 'dotenv/config'
import crypto from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const databasePath = path.resolve(process.env.DATABASE_PATH ?? 'data/janaseva.sqlite')
const district = process.env.DEMO_DISTRICT ?? 'Lucknow'
const users = [
  { key: 'DEMO_FIELD', role: 'field_officer', name: 'Demo Field Officer' },
  { key: 'DEMO_REVIEWER', role: 'reviewer', name: 'Demo Reviewing Officer' },
  { key: 'DEMO_AUTHORITY', role: 'authority', name: 'Demo Authorized Officer' },
]

const db = new DatabaseSync(databasePath)
const now = () => new Date().toISOString()
const passwordHash = (password, salt) => crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex')

if (users.some(({ key }) => !process.env[`${key}_EMAIL`] || !process.env[`${key}_PASSWORD`])) {
  throw new Error('Set DEMO_FIELD_EMAIL/PASSWORD, DEMO_REVIEWER_EMAIL/PASSWORD, and DEMO_AUTHORITY_EMAIL/PASSWORD in .env first.')
}

const userIds = {}
for (const definition of users) {
  const email = process.env[`${definition.key}_EMAIL`].trim().toLowerCase()
  const password = process.env[`${definition.key}_PASSWORD`]
  let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
  if (!user) {
    const id = crypto.randomUUID()
    const salt = crypto.randomBytes(16).toString('hex')
    db.prepare(`INSERT INTO users (id, email, phone_number, full_name, district, district_verified, role, password_salt, password_hash, preferred_language, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'en', ?)`).run(id, email, `+91${Math.floor(1000000000 + Math.random() * 8999999999)}`, definition.name, district, definition.role, salt, passwordHash(password, salt), now())
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
  }
  userIds[definition.role] = user.id
  console.log(`${definition.role}: ${email}`)
}

const existing = db.prepare("SELECT id FROM applications WHERE case_number = 'DEMO-UPIC-001'").get()
if (!existing) {
  const id = crypto.randomUUID()
  const createdAt = now()
  const documents = JSON.stringify([
    { name: 'identity_proof', status: 'pending' },
    { name: 'address_proof', status: 'pending' },
    { name: 'self_declaration', status: 'pending' },
  ])
  db.prepare(`INSERT INTO applications (id, case_number, district, applicant_name, village, purpose, annual_income, stage, status, documents_json, created_by, created_at, updated_at)
    VALUES (?, 'DEMO-UPIC-001', ?, 'Demo Applicant', 'Demo Village', 'education', 180000, 0, 'pending', ?, ?, ?, ?)`).run(id, district, documents, userIds.field_officer, createdAt, createdAt)
  db.prepare('INSERT INTO application_events (application_id, actor_id, kind, created_at) VALUES (?, ?, ?, ?)').run(id, userIds.field_officer, 'created', createdAt)
  console.log('Created DEMO-UPIC-001')
} else {
  console.log('DEMO-UPIC-001 already exists; preserving its workflow state.')
}
