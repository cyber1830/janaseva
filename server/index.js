import 'dotenv/config'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import express from 'express'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { DatabaseSync } from 'node:sqlite'
import { config, hasSupabaseConfig } from './config.js'
import { createPostgresSyncDatabase } from './db/postgres-sync.js'

const scrypt = promisify(crypto.scrypt)
const serverDirectory = path.dirname(fileURLToPath(import.meta.url))
const projectDirectory = path.resolve(serverDirectory, '..')
const databasePath = config.databasePath
const port = config.port
const isProduction = config.isProduction
const allowedRoles = new Set(['field_officer', 'reviewer', 'authority'])
const groqApiKey = process.env.GROQ_API_KEY?.trim() ?? ''
const groqModel = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b'

const sessionLifetimeHours = config.sessionLifetimeHours
const invitationLifetimeDays = config.invitationLifetimeDays
const sessionLifetimeMs = sessionLifetimeHours * 60 * 60 * 1000
const serviceConfig = {
  incomeEducationSlaDays: config.incomeEducationSlaDays,
  incomeOtherSlaDays: config.incomeOtherSlaDays,
}

fs.mkdirSync(path.dirname(databasePath), { recursive: true })
const db = hasSupabaseConfig ? createPostgresSyncDatabase() : new DatabaseSync(databasePath)
if (!hasSupabaseConfig) db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
db.exec(hasSupabaseConfig ? fs.readFileSync(path.join(serverDirectory, 'db', 'schema.sql'), 'utf8') : `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    phone_number TEXT NOT NULL DEFAULT '',
    full_name TEXT NOT NULL,
    district TEXT NOT NULL,
    district_verified INTEGER NOT NULL DEFAULT 0 CHECK (district_verified IN (0, 1)),
    role TEXT NOT NULL CHECK (role IN ('admin', 'field_officer', 'reviewer', 'authority')),
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    preferred_language TEXT NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'hi')),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS invitations (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE,
    district TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('field_officer', 'reviewer', 'authority')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS applications (
    id TEXT PRIMARY KEY,
    case_number TEXT NOT NULL UNIQUE,
    district TEXT NOT NULL COLLATE NOCASE,
    applicant_name TEXT NOT NULL,
    village TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('education', 'other')),
    annual_income INTEGER NOT NULL CHECK (annual_income >= 0),
    stage INTEGER NOT NULL DEFAULT 0 CHECK (stage BETWEEN 0 AND 2),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'returned', 'approved', 'rejected')),
    documents_json TEXT NOT NULL,
    field_note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS applications_district_status ON applications(district, status, created_at);
  CREATE TABLE IF NOT EXISTS application_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS application_events_case ON application_events(application_id, id);
`)

if (!hasSupabaseConfig) {
  const userColumns = db.prepare('PRAGMA table_info(users)').all()
  if (!userColumns.some((column) => column.name === 'district_verified')) {
    db.exec('ALTER TABLE users ADD COLUMN district_verified INTEGER NOT NULL DEFAULT 0 CHECK (district_verified IN (0, 1))')
  }
  if (!userColumns.some((column) => column.name === 'phone_number')) {
    db.exec("ALTER TABLE users ADD COLUMN phone_number TEXT NOT NULL DEFAULT ''")
  }
  db.prepare("UPDATE users SET district_verified = 1 WHERE role IN ('admin', 'reviewer', 'authority')").run()
}

const nowIso = () => new Date().toISOString()
const normalizeEmail = (value) => String(value ?? '').trim().toLowerCase()
const cleanString = (value, limit = 160) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex')

async function passwordHash(password, saltHex) {
  return (await scrypt(password, Buffer.from(saltHex, 'hex'), 64)).toString('hex')
}

async function createPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  return { salt, hash: await passwordHash(password, salt) }
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254
}

function isValidPhone(phone) {
  return /^\+?[1-9]\d{9,14}$/.test(phone)
}

function validatePassword(password) {
  return typeof password === 'string' && password.length >= 12 && password.length <= 128
}

const bootstrapEmail = normalizeEmail(process.env.BOOTSTRAP_ADMIN_EMAIL)
const bootstrapPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD
const bootstrapName = cleanString(process.env.BOOTSTRAP_ADMIN_NAME, 120)
const bootstrapDistrict = cleanString(process.env.BOOTSTRAP_ADMIN_DISTRICT, 120)
const bootstrapConfigured = [bootstrapEmail, bootstrapPassword, bootstrapName, bootstrapDistrict].some(Boolean)
if (bootstrapConfigured && (!bootstrapEmail || !bootstrapPassword || !bootstrapName || !bootstrapDistrict)) {
  throw new Error('Set all BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD, BOOTSTRAP_ADMIN_NAME, and BOOTSTRAP_ADMIN_DISTRICT values, or none.')
}

if (bootstrapConfigured && (!isValidEmail(bootstrapEmail) || !validatePassword(bootstrapPassword))) {
  throw new Error('Bootstrap admin email must be valid and password must contain at least 12 characters.')
}

if (bootstrapConfigured) {
  const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get()
  const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(bootstrapEmail)
  if (!existingAdmin && existingEmail) {
    throw new Error('The configured bootstrap email already belongs to a non-administrator account.')
  }
  if (!existingAdmin) {
    const salt = crypto.randomBytes(16).toString('hex')
    const hash = await passwordHash(bootstrapPassword, salt)
    db.prepare(`
      INSERT INTO users (id, email, full_name, district, district_verified, role, password_salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, 1, 'admin', ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      bootstrapEmail,
      bootstrapName,
      bootstrapDistrict,
      salt,
      hash,
      nowIso(),
    )
    console.info('Created the configured bootstrap administrator account.')
  }
}

const app = express()
app.disable('x-powered-by')
app.set('trust proxy', isProduction ? 1 : false)
app.use(helmet())
app.use(express.json({ limit: '32kb' }))
app.use(cookieParser())

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again later.' },
})
const aiRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many AI guidance requests. Try again in a minute.' },
})

const cookieName = isProduction ? '__Host-janaseva_session' : 'janaseva_session'
const cookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'strict',
  path: '/',
  maxAge: sessionLifetimeMs,
}

function sendError(response, status, error) {
  response.status(status).json({ error })
}

async function createSession(response, userId) {
  const token = crypto.randomBytes(32).toString('base64url')
  const timestamp = nowIso()
  const expiry = new Date(Date.now() + sessionLifetimeMs).toISOString()
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(timestamp)
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, expiry, timestamp)
  response.cookie(cookieName, token, cookieOptions)
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    mobile: user.phone_number ? `${user.phone_number.slice(0, 3)}••••${user.phone_number.slice(-2)}` : '',
    fullName: user.full_name,
    district: user.district,
    districtVerified: Boolean(user.district_verified),
    role: user.role,
    preferredLanguage: user.preferred_language,
  }
}

function requireAuth(request, response, next) {
  const token = request.cookies?.[cookieName]
  if (!token) return sendError(response, 401, 'Please sign in to continue.')
  const session = db.prepare(`
    SELECT users.*, sessions.token_hash
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(hashToken(token), nowIso())
  if (!session) {
    response.clearCookie(cookieName, { ...cookieOptions, maxAge: undefined })
    return sendError(response, 401, 'Your session expired. Please sign in again.')
  }
  request.user = session
  request.sessionHash = session.token_hash
  next()
}

function requireAdmin(request, response, next) {
  if (request.user.role !== 'admin') return sendError(response, 403, 'Administrator access is required.')
  next()
}

function requireDistrict(request, response, next) {
  if (!cleanString(request.user.district, 120)) return sendError(response, 400, 'Your account needs a district assignment.')
  next()
}

function requireVerifiedDistrict(request, response, next) {
  if (!request.user.district_verified) return sendError(response, 403, 'Your account is awaiting district administrator approval.')
  next()
}

const transaction = (operations) => {
  if (hasSupabaseConfig) {
    operations()
    return
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    operations()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

app.get('/api/health', (_request, response) => response.json({ status: 'ok' }))
app.get('/api/config', (_request, response) => response.json({
  service: 'income-certificate',
  supportedLanguages: ['en', 'hi'],
  aiEnabled: Boolean(groqApiKey),
  slaDays: serviceConfig,
  workflow: ['field_verification', 'application_review', 'authorized_decision'],
  checklist: ['identity_proof', 'address_proof', 'self_declaration'],
}))

app.post('/api/auth/register', authRateLimit, async (request, response) => {
  const fullName = cleanString(request.body?.fullName, 120)
  const email = normalizeEmail(request.body?.email)
  const phone = cleanString(request.body?.phone, 20).replace(/[\\s()-]/g, '')
  const district = cleanString(request.body?.district, 120)
  const password = request.body?.password
  const language = request.body?.preferredLanguage === 'hi' ? 'hi' : 'en'
  const invitationCode = cleanString(request.body?.invitationCode, 160)
  if (fullName.length < 2 || !isValidEmail(email) || !isValidPhone(phone) || (!invitationCode && district.length < 2) || !validatePassword(password)) {
    return sendError(response, 400, 'Enter a name, valid mobile number, email, district (unless invited), and password with at least 12 characters.')
  }
  let invite
  if (invitationCode) {
    invite = db.prepare('SELECT * FROM invitations WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
      .get(hashToken(invitationCode), nowIso())
    if (!invite || invite.email.toLowerCase() !== email) {
      return sendError(response, 400, 'That invitation is invalid, expired, or for another email address.')
    }
  }
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return sendError(response, 409, 'An account with that email already exists.')
  }
  const credentials = await createPassword(password)
  const id = crypto.randomUUID()
  const createdAt = nowIso()
  const role = invite?.role ?? 'field_officer'
  const accountDistrict = invite?.district ?? district
  try {
    transaction(() => {
      db.prepare(`
        INSERT INTO users (id, email, phone_number, full_name, district, district_verified, role, password_salt, password_hash, preferred_language, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, email, phone, fullName, accountDistrict, invite ? 1 : 0, role, credentials.salt, credentials.hash, language, createdAt)
      if (invite) db.prepare('UPDATE invitations SET used_at = ? WHERE id = ? AND used_at IS NULL').run(createdAt, invite.id)
    })
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return sendError(response, 409, 'An account with that email already exists.')
    throw error
  }
  await createSession(response, id)
  response.status(201).json({ user: publicUser({
    id,
    email,
    phone_number: phone,
    full_name: fullName,
    district: accountDistrict,
    district_verified: invite ? 1 : 0,
    role,
    preferred_language: language,
  }) })
})

app.post('/api/auth/login', authRateLimit, async (request, response) => {
  const email = normalizeEmail(request.body?.email)
  const password = request.body?.password
  if (!isValidEmail(email) || typeof password !== 'string' || password.length > 128) {
    return sendError(response, 400, 'Enter a valid email address and password.')
  }
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
  const salt = user?.password_salt ?? '00'.repeat(16)
  const expected = user?.password_hash ?? '00'.repeat(64)
  const actual = await passwordHash(password, salt)
  const matches = crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
  if (!user || !matches) return sendError(response, 401, 'Email or password is incorrect.')
  await createSession(response, user.id)
  response.json({ user: publicUser(user) })
})

app.post('/api/auth/logout', requireAuth, (request, response) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(request.sessionHash)
  response.clearCookie(cookieName, { ...cookieOptions, maxAge: undefined })
  response.status(204).end()
})

app.get('/api/auth/me', requireAuth, (request, response) => response.json({ user: publicUser(request.user) }))

app.post('/api/auth/language', requireAuth, (request, response) => {
  const language = request.body?.preferredLanguage
  if (language !== 'en' && language !== 'hi') return sendError(response, 400, 'Select a supported language.')
  db.prepare('UPDATE users SET preferred_language = ? WHERE id = ?').run(language, request.user.id)
  request.user.preferred_language = language
  response.json({ user: publicUser(request.user) })
})

app.get('/api/admin/invitations', requireAuth, requireAdmin, (_request, response) => {
  const invitations = db.prepare(`
    SELECT id, email, district, role, expires_at AS expiresAt, used_at AS usedAt, created_at AS createdAt
    FROM invitations ORDER BY created_at DESC LIMIT 100
  `).all()
  response.json({ invitations })
})

app.post('/api/admin/invitations', requireAuth, requireAdmin, requireDistrict, authRateLimit, (request, response) => {
  const email = normalizeEmail(request.body?.email)
  const district = request.user.district
  const role = cleanString(request.body?.role, 40)
  if (!isValidEmail(email) || district.length < 2 || !allowedRoles.has(role)) {
    return sendError(response, 400, 'Enter a valid email, district, and officer role.')
  }
  const invitationCode = crypto.randomBytes(32).toString('base64url')
  const createdAt = nowIso()
  const expiresAt = new Date(Date.now() + invitationLifetimeDays * 24 * 60 * 60 * 1000).toISOString()
  db.prepare(`
    INSERT INTO invitations (id, email, district, role, token_hash, expires_at, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), email, district, role, hashToken(invitationCode), expiresAt, request.user.id, createdAt)
  response.status(201).json({ invitationCode, expiresAt })
})

app.get('/api/admin/pending-users', requireAuth, requireAdmin, (_request, response) => {
  const users = db.prepare(`
    SELECT id, email, full_name AS fullName, district, role, created_at AS createdAt
    FROM users WHERE district_verified = 0 ORDER BY created_at ASC LIMIT 100
  `).all()
  response.json({ users })
})

app.post('/api/admin/users/:id/approve', requireAuth, requireAdmin, (request, response) => {
  const result = db.prepare('UPDATE users SET district_verified = 1 WHERE id = ? AND district_verified = 0').run(request.params.id)
  if (!(result.changes ?? result.rowCount)) return sendError(response, 404, 'Pending account not found.')
  const user = db.prepare('SELECT id, email, full_name AS fullName, district, role, district_verified AS districtVerified FROM users WHERE id = ?').get(request.params.id)
  response.json({ user })
})

function applicationById(id, user) {
  const row = db.prepare(`
    SELECT * FROM applications
    WHERE id = ? AND (? = 1 OR district = ? COLLATE NOCASE) AND (? = 1 OR created_by = ?)
  `).get(id, user.role === 'admin' ? 1 : 0, user.district, user.district_verified, user.id)
  if (!row) return null
  const history = db.prepare(`
    SELECT application_events.kind, application_events.detail, application_events.created_at AS createdAt,
           users.full_name AS actorName, users.role AS actorRole
    FROM application_events JOIN users ON users.id = application_events.actor_id
    WHERE application_events.application_id = ? ORDER BY application_events.id
  `).all(row.id)
  const documents = JSON.parse(row.documents_json)
  return {
    id: row.id,
    caseNumber: row.case_number,
    district: row.district,
    applicantName: row.applicant_name,
    village: row.village,
    purpose: row.purpose,
    annualIncome: row.annual_income,
    stage: row.stage,
    status: row.status,
    documents,
    fieldNote: row.field_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    history,
  }
}

app.get('/api/districts', requireAuth, requireDistrict, requireVerifiedDistrict, (request, response) => {
  if (request.user.role !== 'admin') return response.json({ districts: [request.user.district] })
  const rows = db.prepare('SELECT district FROM users UNION SELECT district FROM applications ORDER BY district').all()
  response.json({ districts: rows.map((row) => row.district).filter(Boolean) })
})

app.get('/api/applications', requireAuth, requireDistrict, requireVerifiedDistrict, (request, response) => {
  const requestedDistrict = cleanString(request.query?.district, 120)
  const district = request.user.role === 'admin' ? requestedDistrict : request.user.district
  const districtClause = district ? 'district = ? COLLATE NOCASE AND ' : ''
  const districtParams = district ? [district] : []
  const rows = db.prepare(`
    SELECT id FROM applications
    WHERE ${districtClause} (? = 1 OR created_by = ?)
    ORDER BY created_at ASC LIMIT 500
  `).all(...districtParams, request.user.role === 'admin' || request.user.district_verified ? 1 : 0, request.user.id)
  response.json({ applications: rows.map((row) => applicationById(row.id, request.user)) })
})

app.post('/api/applications', requireAuth, requireDistrict, requireVerifiedDistrict, (request, response) => {
  const applicantName = cleanString(request.body?.applicantName, 120)
  const village = cleanString(request.body?.village, 120)
  const purpose = request.body?.purpose
  const annualIncome = Number(request.body?.annualIncome)
  const rawDocuments = Array.isArray(request.body?.documents) ? request.body.documents : []
  const documents = rawDocuments.map((item) => cleanString(item, 100)).filter(Boolean).slice(0, 20)
  if (applicantName.length < 2 || village.length < 2 || !['education', 'other'].includes(purpose) || !Number.isSafeInteger(annualIncome) || annualIncome < 0 || documents.length === 0) {
    return sendError(response, 400, 'Enter the applicant, village, a non-negative annual income, and at least one checklist item.')
  }
  const id = crypto.randomUUID()
  const createdAt = nowIso()
  const year = new Date().getFullYear()
  const caseNumber = `UPIC-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
  db.prepare(`
    INSERT INTO applications (id, case_number, district, applicant_name, village, purpose, annual_income, documents_json, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, caseNumber, request.user.district, applicantName, village, purpose, annualIncome,
    JSON.stringify(documents.map((name) => ({ name, status: 'pending' }))), request.user.id, createdAt, createdAt)
  db.prepare('INSERT INTO application_events (application_id, actor_id, kind, created_at) VALUES (?, ?, ?, ?)')
    .run(id, request.user.id, 'created', createdAt)
  response.status(201).json({ application: applicationById(id, request.user) })
})

function loadCase(request, response, next) {
  const application = applicationById(request.params.id, request.user)
  if (!application) return sendError(response, 404, 'Application not found in your district.')
  request.application = application
  next()
}

app.post('/api/applications/:id/guidance', requireAuth, requireDistrict, requireVerifiedDistrict, loadCase, aiRateLimit, async (request, response) => {
  const application = request.application
  const language = request.body?.language
  const mode = request.body?.mode === 'attention' ? 'attention' : 'guidance'
  if (application.status !== 'pending') return sendError(response, 409, 'AI guidance is available only for applications in progress.')
  if (language !== 'en' && language !== 'hi') return sendError(response, 400, 'Select a supported guidance language.')

  const stageNames = ['field verification', 'application review', 'authorized decision']
  const knownChecklistItems = new Set(['identity_proof', 'address_proof', 'self_declaration'])
  const checklist = application.documents
    .filter((item) => knownChecklistItems.has(item.name))
    .map((item) => ({ item: item.name, status: item.status }))

  if (!groqApiKey) return sendError(response, 503, 'AI guidance is not configured on this server.')

  let groqResponse
  try {
    groqResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${groqApiKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        model: groqModel,
        temperature: 0.2,
        max_tokens: groqModel.includes('gpt-oss') ? 800 : 300,
        ...(groqModel.includes('gpt-oss') ? {} : { response_format: { type: 'json_object' } }),
        messages: [
          {
            role: 'system',
            content: [
              'You are a careful assistant for staff processing Uttar Pradesh income-certificate applications.',
              'Return only valid JSON with this shape: {"suggestions":["...","...","..."]}.',
              'Include exactly three short, actionable suggestions, each no more than 18 words, in the requested language.',
              'Write like an experienced district office colleague giving a quick handoff: natural, direct, and practical.',
              'Avoid robotic phrases, corporate wording, filler, headings, emojis, and phrases such as AI suggests or please consider.',
              'Use simple field-worker language. Prefer direct verbs such as check, ask, record, confirm, or attach.',
              mode === 'attention' ? 'Start with the single most important thing that needs attention right now, then give two practical follow-up actions.' : 'Give three practical checks for this workflow step.',
              'Use only the supplied workflow step and checklist names/statuses.',
              'This application does not store or expose uploaded files. Checklist statuses are tracking markers, not proof that documents exist, are readable, or are sufficient.',
              'Never claim to have seen files, field evidence, or local rules. Do not invent legal requirements.',
              'Remind the officer to verify any requirements against current district rules.',
              'Never assess eligibility or recommend approving, rejecting, or returning an application.',
              'The officer makes every decision.',
            ].join(' '),
          },
          {
            role: 'user',
            content: JSON.stringify({
              service: 'Uttar Pradesh income certificate',
              step: stageNames[application.stage],
              checklist,
              language: language === 'hi' ? 'Hindi' : 'English',
              mode,
            }),
          },
        ],
      }),
    })
  } catch (error) {
    console.error('Groq guidance request failed before a response was received.', error)
    return sendError(response, 502, 'AI guidance could not be reached. Try again later.')
  }

  if (!groqResponse.ok) {
    const providerError = await groqResponse.text().catch(() => '')
    console.error(`Groq guidance request returned HTTP ${groqResponse.status}: ${providerError.slice(0, 500)}`)
    const providerHint = groqResponse.status === 401
      ? 'The Groq API key is invalid or expired.'
      : groqResponse.status === 403
        ? 'The configured Groq model is not available to this key.'
        : groqResponse.status === 429
          ? 'The Groq quota or rate limit has been reached.'
          : 'The Groq model or request format was rejected.'
    let providerDetail = ''
    try {
      const parsedError = JSON.parse(providerError)
      providerDetail = cleanString(parsedError?.error?.message ?? parsedError?.message, 240)
    } catch {
      providerDetail = ''
    }
    return sendError(response, 502, `AI provider rejected the request (${groqResponse.status}). ${providerHint}${providerDetail ? ` Details: ${providerDetail}` : ''}`)
  }

  let result
  try {
    result = await groqResponse.json()
  } catch (error) {
    console.error('Groq guidance response was not valid JSON.', error)
    return sendError(response, 502, 'AI guidance returned an invalid response. Try again later.')
  }
  const guidance = result.choices?.[0]?.message?.content
  if (typeof guidance !== 'string' || !guidance.trim()) {
    console.error('Groq guidance response did not contain text.')
    return sendError(response, 502, 'AI guidance returned an empty response. Try again later.')
  }
  let parsedGuidance
  try {
    const jsonText = guidance.match(/\{[\s\S]*\}/)?.[0] ?? guidance
    parsedGuidance = JSON.parse(jsonText)
  } catch (error) {
    console.error('Groq guidance response did not match the requested JSON format.', error)
    return sendError(response, 502, 'AI guidance returned an invalid format. Try again later.')
  }
  const suggestions = parsedGuidance?.suggestions
  if (!Array.isArray(suggestions) || suggestions.length !== 3
    || suggestions.some((item) => typeof item !== 'string' || !item.trim() || item.length > 260)) {
    console.error('Groq guidance response did not contain exactly three concise suggestions.')
    return sendError(response, 502, 'AI guidance returned an invalid format. Try again later.')
  }
  response.json({ suggestions: suggestions.map((item) => item.trim()) })
})

function recordEvent(applicationId, actorId, kind, detail = '') {
  const createdAt = nowIso()
  db.prepare('INSERT INTO application_events (application_id, actor_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(applicationId, actorId, kind, detail, createdAt)
  db.prepare('UPDATE applications SET updated_at = ? WHERE id = ?').run(createdAt, applicationId)
}

app.patch('/api/applications/:id/documents/:index', requireAuth, requireDistrict, requireVerifiedDistrict, loadCase, (request, response) => {
  const index = Number(request.params.index)
  const documents = request.application.documents
  if (request.user.role !== 'field_officer' && request.user.role !== 'reviewer') return sendError(response, 403, 'Only field and review officers can update checklist items.')
  if (!Number.isInteger(index) || index < 0 || index >= documents.length) return sendError(response, 400, 'Checklist item not found.')
  if (request.application.status === 'approved' || request.application.status === 'rejected') return sendError(response, 409, 'A completed application cannot be changed.')
  const status = request.body?.status
  if (status !== 'pending' && status !== 'verified') return sendError(response, 400, 'Select a valid checklist status.')
  documents[index].status = status
  db.prepare('UPDATE applications SET documents_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(documents), nowIso(), request.application.id)
  recordEvent(request.application.id, request.user.id, 'document_checked', documents[index].name)
  response.json({ application: applicationById(request.application.id, request.user) })
})

app.post('/api/applications/:id/notes', requireAuth, requireDistrict, requireVerifiedDistrict, loadCase, (request, response) => {
  const note = cleanString(request.body?.note, 2000)
  if (!note) return sendError(response, 400, 'Enter a field note before saving.')
  if (request.application.status === 'approved' || request.application.status === 'rejected') return sendError(response, 409, 'A completed application cannot be changed.')
  db.prepare('UPDATE applications SET field_note = ?, updated_at = ? WHERE id = ?').run(note, nowIso(), request.application.id)
  recordEvent(request.application.id, request.user.id, 'note', note)
  response.json({ application: applicationById(request.application.id, request.user) })
})

app.post('/api/applications/:id/advance', requireAuth, requireDistrict, requireVerifiedDistrict, loadCase, (request, response) => {
  const application = request.application
  if (application.status !== 'pending' || application.stage >= 2) return sendError(response, 409, 'This application cannot advance from its current state.')
  const allowedRolesForStage = application.stage === 0 ? new Set(['field_officer']) : new Set(['reviewer'])
  if (!allowedRolesForStage.has(request.user.role)) {
    return sendError(response, 403, application.stage === 0 ? 'Field officer access is required for verification.' : 'Reviewer access is required for this step.')
  }
  if (application.stage === 1 && application.documents.some((item) => item.status !== 'verified')) {
    return sendError(response, 409, 'Check every checklist item before completing the application review.')
  }
  const nextStage = application.stage + 1
  const eventKind = application.stage === 0 ? 'field_verified' : 'application_reviewed'
  const timestamp = nowIso()
  transaction(() => {
    db.prepare('UPDATE applications SET stage = ?, updated_at = ? WHERE id = ?').run(nextStage, timestamp, application.id)
    db.prepare('INSERT INTO application_events (application_id, actor_id, kind, created_at) VALUES (?, ?, ?, ?)')
      .run(application.id, request.user.id, eventKind, timestamp)
    if (nextStage === 2) {
      db.prepare('INSERT INTO application_events (application_id, actor_id, kind, created_at) VALUES (?, ?, ?, ?)')
        .run(application.id, request.user.id, 'decision_requested', timestamp)
    }
  })
  response.json({ application: applicationById(application.id, request.user) })
})

app.post('/api/applications/:id/decisions', requireAuth, requireDistrict, requireVerifiedDistrict, loadCase, (request, response) => {
  const application = request.application
  const decision = request.body?.decision
  const detail = cleanString(request.body?.reason, 1000)
  if (request.user.role !== 'authority' && request.user.role !== 'admin') return sendError(response, 403, 'Authorized officer or administrator access is required to record this decision.')
  if (application.status !== 'pending' || application.stage !== 2) return sendError(response, 409, 'This application already has a final state or is not ready for a decision.')
  if (!['approve', 'reject', 'return'].includes(decision)) return sendError(response, 400, 'Select approve, reject, or return.')
  if (decision !== 'approve' && !detail) return sendError(response, 400, 'A reason is required for a return or rejection.')
  const status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'returned'
  const timestamp = nowIso()
  transaction(() => {
    db.prepare('UPDATE applications SET status = ?, updated_at = ? WHERE id = ?').run(status, timestamp, application.id)
    db.prepare('INSERT INTO application_events (application_id, actor_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(application.id, request.user.id, decision, detail, timestamp)
  })
  response.json({ application: applicationById(application.id, request.user) })
})

app.post('/api/applications/:id/resubmit', requireAuth, requireDistrict, requireVerifiedDistrict, loadCase, (request, response) => {
  const application = request.application
  if (application.status !== 'returned') return sendError(response, 409, 'Only returned applications can be marked resubmitted.')
  const timestamp = nowIso()
  transaction(() => {
    db.prepare("UPDATE applications SET status = 'pending', updated_at = ? WHERE id = ?").run(timestamp, application.id)
    db.prepare('INSERT INTO application_events (application_id, actor_id, kind, created_at) VALUES (?, ?, ?, ?)')
      .run(application.id, request.user.id, 'resubmitted', timestamp)
  })
  response.json({ application: applicationById(application.id, request.user) })
})

app.use('/api', (_request, response) => sendError(response, 404, 'API endpoint not found.'))

if (isProduction) {
  const frontendDirectory = path.join(projectDirectory, 'dist')
  if (!fs.existsSync(frontendDirectory)) throw new Error('Build the frontend before starting the production server.')
  app.use(express.static(frontendDirectory, { index: false, maxAge: '1h' }))
  app.get(/.*/, (_request, response) => response.sendFile(path.join(frontendDirectory, 'index.html')))
}

app.use((error, _request, response, _next) => {
  console.error('Unhandled API error:', error)
  if (response.headersSent) return
  sendError(response, 500, 'An unexpected server error occurred.')
})

const host = isProduction ? '0.0.0.0' : '127.0.0.1'
let server
if (!process.env.VERCEL) {
  server = app.listen(port, host, () => {
    console.info(`Janaseva API listening on http://${host}:${port}`)
  })
}

export default app

function shutdown() {
  const closeDatabase = () => {
    db.close()
    process.exit(0)
  }
  if (server) server.close(closeDatabase)
  else closeDatabase()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
