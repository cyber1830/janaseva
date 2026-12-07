import path from 'node:path'
import { fileURLToPath } from 'node:url'

const serverDirectory = path.dirname(fileURLToPath(import.meta.url))
export const projectDirectory = path.resolve(serverDirectory, '..')

const positiveInteger = (name, fallback) => {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer.`)
  return value
}

export const config = Object.freeze({
  port: Number(process.env.PORT ?? 3000),
  isProduction: process.env.NODE_ENV === 'production',
  databasePath: path.resolve(process.env.DATABASE_PATH ?? path.join(projectDirectory, 'data', 'janaseva.sqlite')),
  databaseUrl: process.env.DATABASE_URL?.trim() ?? '',
  supabaseUrl: process.env.SUPABASE_URL?.trim() ?? '',
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '',
  sessionLifetimeHours: positiveInteger('SESSION_LIFETIME_HOURS', 24),
  invitationLifetimeDays: positiveInteger('INVITATION_LIFETIME_DAYS', 7),
  incomeEducationSlaDays: positiveInteger('INCOME_EDUCATION_SLA_DAYS', 7),
  incomeOtherSlaDays: positiveInteger('INCOME_OTHER_SLA_DAYS', 15),
})

export const hasSupabaseConfig = Boolean(config.databaseUrl && config.supabaseUrl && config.supabaseServiceRoleKey)
