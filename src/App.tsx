import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  FileCheck2,
  FilePlus2,
  FileText,
  Languages,
  LogOut,
  MapPin,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import './App.css'

type Role = 'admin' | 'field_officer' | 'reviewer' | 'authority'
type Language = 'en' | 'hi'
type CaseStatus = 'pending' | 'returned' | 'approved' | 'rejected'
type Purpose = 'education' | 'other'
type CaseEvent = {
  kind: string
  detail: string
  createdAt: string
  actorName: string
  actorRole: Role
}
type Application = {
  id: string
  caseNumber: string
  district: string
  applicantName: string
  village: string
  purpose: Purpose
  annualIncome: number
  stage: 0 | 1 | 2
  status: CaseStatus
  documents: { name: string; status: 'pending' | 'verified' }[]
  fieldNote: string
  createdAt: string
  updatedAt: string
  history: CaseEvent[]
}
type User = {
  id: string
  email: string
  fullName: string
  district: string
  districtVerified: boolean
  role: Role
  preferredLanguage: Language
  mobile: string
}
type ServiceConfig = {
  service: string
  supportedLanguages: Language[]
  aiEnabled: boolean
  slaDays: { incomeEducationSlaDays: number; incomeOtherSlaDays: number }
  workflow: string[]
  checklist: string[]
}
type Invitation = {
  id: string
  email: string
  district: string
  role: Exclude<Role, 'admin'>
  expiresAt: string
  usedAt: string | null
  createdAt: string
}
type PendingUser = { id: string; email: string; fullName: string; district: string; role: Role; createdAt: string }

function normalizeApplication(application: Application): Application {
  return {
    ...application,
    applicantName: String(application.applicantName ?? ''),
    village: String(application.village ?? ''),
    district: String(application.district ?? ''),
    documents: Array.isArray(application.documents) ? application.documents.filter(Boolean).map((document) => ({
      name: String(document?.name ?? ''),
      status: document?.status === 'verified' ? 'verified' : 'pending',
    })) : [],
    history: Array.isArray(application.history) ? application.history.filter(Boolean).map((entry) => ({
      kind: String(entry?.kind ?? 'event'),
      detail: String(entry?.detail ?? ''),
      createdAt: String(entry?.createdAt ?? application.updatedAt ?? application.createdAt ?? new Date().toISOString()),
      actorName: String(entry?.actorName ?? ''),
      actorRole: entry?.actorRole ?? 'field_officer',
    })) : [],
    fieldNote: String(application.fieldNote ?? ''),
    annualIncome: Number(application.annualIncome ?? 0),
    stage: application.stage === 1 || application.stage === 2 ? application.stage : 0,
    status: application.status === 'returned' || application.status === 'approved' || application.status === 'rejected' ? application.status : 'pending',
  }
}

class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  })
  const result = await response.json().catch(() => ({})) as { error?: string } & T
  if (!response.ok) throw new ApiError(response.status, result.error ?? '')
  return result
}

const requestBody = (body: unknown): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
})

const patchBody = (body: unknown): RequestInit => ({
  method: 'PATCH',
  body: JSON.stringify(body),
})

const roleStages: Record<Role, number[]> = {
  admin: [2],
  field_officer: [0, 1],
  reviewer: [0, 1],
  authority: [2],
}

const languageNames: Record<Language, string> = { en: 'English', hi: 'हिन्दी' }

function getAgeDays(createdAt: string) {
  return Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 86_400_000))
}

function App() {
  const { t, i18n } = useTranslation()
  const [user, setUser] = useState<User | null>(null)
  const [config, setConfig] = useState<ServiceConfig | null>(null)
  const [applications, setApplications] = useState<Application[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [screen, setScreen] = useState<'queue' | 'case' | 'decision' | 'flow' | 'otp' | 'mobile' | 'pending'>('queue')
  const [ready, setReady] = useState(false)
  const [errorKey, setErrorKey] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [authForm, setAuthForm] = useState({ fullName: '', phone: '', email: '', password: '', district: '', invitationCode: '' })
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | CaseStatus | 'completed'>('all')
  const [districtFilter, setDistrictFilter] = useState('')
  const [districts, setDistricts] = useState<string[]>([])
  const [showNewCase, setShowNewCase] = useState(false)
  const [caseForm, setCaseForm] = useState({ applicantName: '', village: '', purpose: 'education' as Purpose, annualIncome: '' })
  const [noteDraft, setNoteDraft] = useState('')
  const [checklistOverrides, setChecklistOverrides] = useState<Record<string, boolean>>({})
  const [aiGuidance, setAiGuidance] = useState<{ caseId: string; stage: number; suggestions: string[] } | null>(null)
  const [aiMode, setAiMode] = useState<'guidance' | 'attention'>('guidance')
  const [aiError, setAiError] = useState<{ caseId: string; stage: number; key: string } | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [decision, setDecision] = useState<'approve' | 'reject' | 'return' | null>(null)
  const [decisionReason, setDecisionReason] = useState('')
  const [inviteForm, setInviteForm] = useState({ email: '', role: 'reviewer' as Exclude<Role, 'admin'> })
  const [invitations, setInvitations] = useState<Invitation[]>([])
  const [pendingUsers, setPendingUsers] = useState<PendingUser[]>([])
  const [invitationCode, setInvitationCode] = useState('')

  const language: Language = i18n.language.startsWith('hi') ? 'hi' : 'en'
  const ui = (english: string, hindi: string) => language === 'hi' ? hindi : english
  const locale = language === 'hi' ? 'hi-IN' : 'en-IN'
  const error = errorKey ? t(errorKey, { defaultValue: t('requestFailed') }) : ''
  const selected = applications.find((application) => application.id === selectedId) ?? null
  const fieldTask = selected ?? applications[0] ?? null
  const roleLabel = (role: Role) => t(`roles.${role}`)
  const appError = useCallback((reason: unknown) => {
    setErrorKey(reason instanceof ApiError ? `error${reason.status}` : 'requestFailed')
  }, [])

  const loadApplications = useCallback(async () => {
    const query = user?.role === 'admin' && districtFilter ? `?district=${encodeURIComponent(districtFilter)}` : ''
    const result = await api<{ applications: Application[] }>(`/api/applications${query}`)
    const safeApplications = Array.isArray(result.applications) ? result.applications.map(normalizeApplication) : []
    setApplications(safeApplications)
    setSelectedId((current) => safeApplications.some((item) => item.id === current)
      ? current
      : safeApplications[0]?.id ?? '')
  }, [districtFilter, user?.role])

  useEffect(() => {
    if (!user) return
    void api<{ districts: string[] }>('/api/districts').then((result) => setDistricts(result.districts)).catch(appError)
  }, [appError, user])

  useEffect(() => {
    let active = true
    const loadWorkspace = async () => {
      try {
        const [serviceConfig, session] = await Promise.all([
          api<ServiceConfig>('/api/config'),
          api<{ user: User }>('/api/auth/me').catch((reason: unknown) => {
            if (reason instanceof ApiError && reason.status === 401) return null
            throw reason
          }),
        ])
        if (!active) return
        setConfig(serviceConfig)
        if (session) {
          setUser(session.user)
          void i18n.changeLanguage(session.user.preferredLanguage)
          if (session.user.districtVerified) await loadApplications()
        }
      } catch (reason) {
        if (active) appError(reason)
      } finally {
        if (active) setReady(true)
      }
    }
    void loadWorkspace()
    return () => { active = false }
  }, [appError, i18n, loadApplications])

  useEffect(() => {
    document.documentElement.lang = language
    document.documentElement.dir = 'ltr'
    try {
      localStorage.setItem('janaseva-language', language)
    } catch (reason) {
      console.warn('Could not save the selected language.', reason)
    }
  }, [language])

  useEffect(() => {
    if (user?.role !== 'admin') return
    Promise.all([
      api<{ invitations: Invitation[] }>('/api/admin/invitations'),
      api<{ users: PendingUser[] }>('/api/admin/pending-users'),
    ])
      .then(([invitationResult, pendingResult]) => { setInvitations(invitationResult.invitations); setPendingUsers(pendingResult.users) })
      .catch(appError)
  }, [appError, user])

  const sortedApplications = useMemo(() => applications.slice().sort((left, right) => {
    const leftAge = getAgeDays(left.createdAt)
    const rightAge = getAgeDays(right.createdAt)
    const leftSla = left.purpose === 'education' ? config?.slaDays.incomeEducationSlaDays ?? 7 : config?.slaDays.incomeOtherSlaDays ?? 15
    const rightSla = right.purpose === 'education' ? config?.slaDays.incomeEducationSlaDays ?? 7 : config?.slaDays.incomeOtherSlaDays ?? 15
    const leftLate = left.status === 'pending' && leftAge >= leftSla
    const rightLate = right.status === 'pending' && rightAge >= rightSla
    return Number(rightLate) - Number(leftLate) || rightAge - leftAge
  }), [applications, config])

  const visibleApplications = sortedApplications.filter((application) => {
    const query = search.trim().toLocaleLowerCase(locale)
    const matchesText = !query || `${application.applicantName} ${application.caseNumber} ${application.village}`
      .toLocaleLowerCase(locale).includes(query)
    const matchesFilter = filter === 'all'
      || (filter === 'completed' && ['approved', 'rejected'].includes(application.status))
      || application.status === filter
    return matchesText && matchesFilter
  })
  const pendingCount = applications.filter((application) => application.status === 'pending').length
  const attentionCount = applications.filter((application) => {
    const sla = application.purpose === 'education' ? config?.slaDays.incomeEducationSlaDays ?? 7 : config?.slaDays.incomeOtherSlaDays ?? 15
    return application.status === 'pending' && getAgeDays(application.createdAt) >= sla
  }).length
  const approvedCount = applications.filter((application) => application.status === 'approved').length
  const stageLabels = [t('fieldVerification'), t('applicationReview'), t('authorizedDecision')]
  const documentLabels: Record<string, string> = {
    identity_proof: t('identityProof'),
    address_proof: t('addressProof'),
    self_declaration: t('selfDeclaration'),
  }
  const historyLabels: Record<string, string> = {
    created: 'created',
    document_checked: 'documentChecked',
    note: 'note',
    field_verified: 'fieldVerified',
    application_reviewed: 'reviewed',
    decision_requested: 'decisionRequested',
    approve: 'decisionApprove',
    reject: 'decisionReject',
    return: 'decisionReturn',
    resubmitted: 'resubmitted',
  }

  const changeLanguage = (nextLanguage: Language) => {
    void i18n.changeLanguage(nextLanguage)
    if (user) {
      api('/api/auth/language', requestBody({ preferredLanguage: nextLanguage })).catch(appError)
      setUser({ ...user, preferredLanguage: nextLanguage })
    }
  }

  const handleAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setErrorKey('')
    setBusy(true)
    try {
      const path = authMode === 'login' ? '/api/auth/login' : '/api/auth/register'
      const body = authMode === 'login'
        ? { email: authForm.email, password: authForm.password }
        : { ...authForm, preferredLanguage: language }
      const result = await api<{ user: User }>(path, requestBody(body))
      setUser(result.user)
      void i18n.changeLanguage(result.user.preferredLanguage)
      if (result.user.districtVerified) {
        await loadApplications()
        setNotice(authMode === 'login' ? t('loginSuccess') : t('accountCreated'))
      } else {
        setScreen('pending')
        setNotice('')
      }
    } catch (reason) {
      appError(reason)
    } finally {
      setBusy(false)
    }
  }

  const logout = async () => {
    setBusy(true)
    setErrorKey('')
    try {
      await api('/api/auth/logout', { method: 'POST' })
      setUser(null)
      setApplications([])
      setInvitations([])
      setSelectedId('')
      setScreen('queue')
      setDecision(null)
      setDecisionReason('')
      setNotice('')
    } catch (reason) {
      appError(reason)
    } finally {
      setBusy(false)
    }
  }

  const createApplication = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!config) return
    setBusy(true)
    setErrorKey('')
    try {
      const result = await api<{ application: Application }>('/api/applications', requestBody({
        ...caseForm,
        annualIncome: Number(caseForm.annualIncome),
        documents: config.checklist,
      }))
      await loadApplications()
      setSelectedId(result.application.id)
      setScreen('case')
      setNoteDraft('')
      setShowNewCase(false)
      setCaseForm({ applicantName: '', village: '', purpose: 'education', annualIncome: '' })
      setNotice(t('applicationCreated'))
    } catch (reason) {
      appError(reason)
    } finally {
      setBusy(false)
    }
  }

  const updateApplication = async (path: string, init: RequestInit, successMessage = t('actionSaved')) => {
    if (!selected) return false
    setBusy(true)
    setErrorKey('')
    try {
      const result = await api<{ application: Application }>(`/api/applications/${selected.id}${path}`, init)
      setApplications((current) => current.map((item) => item.id === result.application.id ? result.application : item))
      setNotice(successMessage)
      return true
    } catch (reason) {
      appError(reason)
      return false
    } finally {
      setBusy(false)
    }
  }

  const requestAiGuidance = async (mode: 'guidance' | 'attention' = 'guidance') => {
    if (!selected) return
    const caseId = selected.id
    const stage = selected.stage
    setAiBusy(true)
    setAiMode(mode)
    setAiError(null)
    setAiGuidance(null)
    try {
      const result = await api<{ suggestions: string[] }>(
        `/api/applications/${caseId}/guidance`,
        requestBody({ language, mode }),
      )
      setAiGuidance({ caseId, stage, suggestions: result.suggestions })
    } catch (reason) {
      setAiError({
        caseId,
        stage,
        key: reason instanceof ApiError && reason.status === 503 ? 'aiNotConfigured' : 'aiRequestFailed',
      })
    } finally {
      setAiBusy(false)
    }
  }

  const saveNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const note = noteDraft.trim()
    if (!note) return
    if (await updateApplication('/notes', requestBody({ note }), t('noteSaved'))) setNoteDraft('')
  }

  const saveDecision = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!decision) return
    if (decision !== 'approve' && !decisionReason.trim()) {
      setErrorKey('reasonRequired')
      return
    }
    if (await updateApplication('/decisions', requestBody({ decision, reason: decisionReason.trim() }))) {
      setDecision(null)
      setDecisionReason('')
      setScreen('case')
    }
  }

  const createInvitation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setErrorKey('')
    setInvitationCode('')
    try {
      const result = await api<{ invitationCode: string }>('/api/admin/invitations', requestBody(inviteForm))
      setInvitationCode(result.invitationCode)
      setInviteForm({ ...inviteForm, email: '' })
      const refreshed = await api<{ invitations: Invitation[] }>('/api/admin/invitations')
      setInvitations(refreshed.invitations)
    } catch (reason) {
      appError(reason)
    } finally {
      setBusy(false)
    }
  }

  const approveUser = async (id: string) => {
    setBusy(true)
    try {
      await api(`/api/admin/users/${id}/approve`, requestBody({}))
      setPendingUsers((current) => current.filter((pendingUser) => pendingUser.id !== id))
      setNotice(t('accountApproved'))
    } catch (reason) {
      appError(reason)
    } finally {
      setBusy(false)
    }
  }

  const formatDate = (value: string) => new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))

  if (!ready) return <main className="loading-screen"><span className="spinner" />{t('loading')}</main>
  if (!config) return <main className="loading-screen"><p>{error || t('loadingError')}</p></main>

  if (screen === 'flow' && user) {
    return (
      <main className="reference-screen flow-screen">
        <header className="reference-topbar"><span className="wordmark">{t('brand')}</span><button className="button button-secondary compact" onClick={() => setScreen('queue')}>{ui('Back to queue', 'कतार पर जाएँ')}</button></header>
        <section className="reference-intro"><h1>{ui('Income certificate: case flow', 'आय प्रमाण पत्र प्रक्रिया')}</h1><p>{ui('Every move is logged. Groq only suggests; the officer decides.', 'हर गतिविधि दर्ज होती है। Groq केवल सुझाव देता है; निर्णय अधिकारी का है।')}</p></section>
        <div className="flow-grid">{[
          ['1', ui('Received', 'प्राप्त'), ui('District queue', 'जिला कतार')],
          ['2', ui('Field verification', 'क्षेत्र सत्यापन'), ui('Lekhpal / verifier', 'लेखपाल / सत्यापक')],
          ['3', ui('Application review', 'आवेदन समीक्षा'), ui('Reviewing officer', 'समीक्षा अधिकारी')],
          ['4', ui('Authorized decision', 'अधिकृत निर्णय'), ui('Tehsildar / authorized', 'तहसीलदार / अधिकृत अधिकारी')],
        ].map(([number, title, detail]) => <button className="reference-card flow-step-card flow-step-button" key={number} onClick={() => { setSelectedId((current) => current || applications[0]?.id || ''); setScreen(number === '1' ? 'queue' : number === '4' ? 'decision' : 'case') }}><span>{number}</span><h2>{title}</h2><p>{detail}</p><small>Open working screen →</small></button>)}</div>
        <div className="outcome-grid"><article className="reference-card outcome approved"><strong>{ui('Approved', 'स्वीकृत')}</strong><p>{ui('Certificate issued, applicant notified.', 'प्रमाण पत्र जारी हुआ और आवेदक को सूचना दी गई।')}</p></article><article className="reference-card outcome returned"><strong>{ui('Returned', 'वापस')}</strong><p>{ui('Goes back to the earlier stage with a required note.', 'आवश्यक टिप्पणी के साथ पिछले चरण में वापस भेजा गया।')}</p></article><article className="reference-card outcome rejected"><strong>{ui('Rejected', 'अस्वीकृत')}</strong><p>{ui('Reason recorded and shared with the applicant.', 'कारण दर्ज करके आवेदक के साथ साझा किया गया।')}</p></article></div>
        <article className="reference-card screens-card"><span>{ui('LIVE WORKFLOW', 'वास्तविक कार्यप्रवाह')}</span><p>{ui('These controls open the real queue, case checklist, history, field note, and decision actions for your signed-in district.', 'ये नियंत्रण आपके जिले की वास्तविक कतार, जाँच सूची, इतिहास, फील्ड नोट और निर्णय कार्य खोलते हैं।')}</p><div className="reference-actions"><button className="button button-secondary" onClick={() => setScreen('queue')}>{ui('Open my queue', 'मेरी कतार खोलें')}</button><button className="button button-primary" onClick={() => setScreen('mobile')}>{ui('Open field tasks', 'फील्ड कार्य खोलें')}</button></div></article>
      </main>
    )
  }

  if (screen === 'otp') {
    return (
      <main className="reference-screen otp-screen">
        <header className="reference-topbar"><span className="wordmark">{t('brand')}</span><button className="button button-secondary compact" onClick={() => setScreen('flow')}>← {t('processFlow')}</button></header>
        <section className="reference-intro"><h1>{t('verifyAndEnter')}</h1></section>
        <div className="otp-grid"><article className="reference-card otp-card"><span>{t('otpStep')}</span><p>{t('otpSent', { mobile: user?.mobile || '••••' })}</p><label>{t('otpCode')}<input inputMode="numeric" maxLength={6} placeholder={t('otpPlaceholder')} /></label><div className="reference-actions"><button className="button button-primary" onClick={() => setScreen('queue')}>{t('verify')}</button><button className="button button-secondary">{t('resend')}</button></div></article><article className="reference-card otp-card"><span>{t('roleStep')}</span><p>{t('multipleRolesHint')}</p><label>{t('district')}<select defaultValue=""><option value="" disabled>{t('selectDistrict')}</option>{user?.district && <option value={user.district}>{user.district}</option>}</select></label><span>{t('actingAs')}</span><div className="role-options"><button>{t('roles.admin')}</button><button>{t('roles.field_officer')}</button><button>{t('roles.reviewer')}</button><button>{t('roles.authority')}</button></div><button className="button button-primary full-width" onClick={() => setScreen('queue')}>{t('openQueue')}</button></article></div>
        <p className="reference-footnote">{t('sessionNotice')}</p>
      </main>
    )
  }

  if (screen === 'mobile' && user) {
    if (fieldTask) {
      const updateFieldCheck = async (index: number, checked: boolean) => {
        setSelectedId(fieldTask.id)
        await api(`/api/applications/${fieldTask.id}/documents/${index}`, patchBody({ status: checked ? 'verified' : 'pending' }))
        await loadApplications()
      }
      return (
        <main className="reference-screen mobile-screen"><header className="reference-topbar"><span className="wordmark">Jana<span>seva</span></span><button className="button button-secondary" onClick={() => setScreen('flow')}>{ui('Flow', 'कार्यप्रवाह')}</button></header><h1>{ui('My field tasks', 'मेरे फील्ड कार्य')}</h1><article className="reference-card task-card"><strong className="due-pill">{fieldTask.status === 'pending' ? ui('Due today', 'आज अंतिम तिथि') : fieldTask.status}</strong><h2>{fieldTask.caseNumber} · {fieldTask.applicantName}</h2><p>{fieldTask.village}, {fieldTask.district}</p><label className="task-check"><input type="checkbox" checked={fieldTask.documents[0]?.status === 'verified'} onChange={(event) => void updateFieldCheck(0, event.target.checked)} /> {ui('Identity proof checked', 'पहचान प्रमाण जाँचा')}</label><label className="task-check"><input type="checkbox" checked={fieldTask.documents[1]?.status === 'verified'} onChange={(event) => void updateFieldCheck(1, event.target.checked)} /> {ui('Income proof checked', 'आय प्रमाण जाँचा')}</label><label className="visit-label">{ui('VISIT NOTES', 'भेंट टिप्पणी')}<textarea rows={4} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} placeholder={ui('Record factual observations', 'तथ्यात्मक निरीक्षण दर्ज करें')} /></label><button className="button button-secondary full-width" onClick={() => setScreen('case')}>{ui('Open case and AI assistance', 'केस और AI सहायता खोलें')}</button><button className="button button-primary full-width" disabled={busy || !noteDraft.trim()} onClick={() => void updateApplication('/notes', requestBody({ note: noteDraft.trim() }), t('noteSaved')).then(() => setNoteDraft(''))}>{ui('Submit report', 'रिपोर्ट भेजें')}</button></article><button className="button button-secondary" onClick={() => setScreen('queue')}>{ui('Back to queue', 'कतार पर जाएँ')}</button><p className="reference-footnote">{ui('Works with weak signal: reports save on the phone and send when online.', 'कमज़ोर नेटवर्क में भी काम करता है: रिपोर्ट फोन पर सुरक्षित होती है और ऑनलाइन होने पर भेजी जाती है।')}</p></main>
      )
    }
    return <main className="reference-screen mobile-screen"><h1>{ui('No field tasks yet', 'अभी कोई फील्ड कार्य नहीं है')}</h1></main>
  }

  if (user && !user.districtVerified) {
    return <main className="auth-page pending-page"><section className="auth-card pending-card"><div className="brand-lockup"><span className="wordmark">{t('brand')}</span></div><p className="eyebrow">{t('pendingApprovalLabel')}</p><h1>{t('pendingApprovalTitle')}</h1><p className="muted">{t('pendingApprovalDescription', { district: user.district })}</p><div className="pending-status">{t('pendingApprovalStatus')}</div><button className="button button-secondary full-width" onClick={() => void logout()}>{t('logout')}</button></section></main>
  }

  if (!user) {
    return (
      <main className="auth-page">
        <div className="auth-language">
          <Languages size={17} />
          <select aria-label={t('language')} value={language} onChange={(event) => changeLanguage(event.target.value as Language)}>
            {Object.entries(languageNames).map(([code, name]) => <option value={code} key={code}>{name}</option>)}
          </select>
        </div>
        <section className="auth-card">
          <div className="brand-lockup"><span className="wordmark">{t('brand')}</span></div>
          <h1>{t(authMode === 'login' ? 'loginTitle' : 'registerTitle')}</h1>
          <p className="muted">{t(authMode === 'login' ? 'loginDescription' : 'registerDescription')}</p>
          <form className="stack-form" onSubmit={handleAuth}>
            {authMode === 'register' && <>
              <label>{t('fullName')}<input autoComplete="name" required minLength={2} maxLength={120} value={authForm.fullName} onChange={(event) => setAuthForm({ ...authForm, fullName: event.target.value })} /></label>
            </>}
            {authMode === 'register' && <label>Mobile number<input type="tel" autoComplete="tel" required pattern="\+?[1-9][0-9]{9,14}" placeholder="+91 9876543210" value={authForm.phone} onChange={(event) => setAuthForm({ ...authForm, phone: event.target.value })} /></label>}
            <label>{t('email')}<input type="email" autoComplete="email" required maxLength={254} value={authForm.email} onChange={(event) => setAuthForm({ ...authForm, email: event.target.value })} /></label>
            <label>{t('password')}<input type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} required minLength={authMode === 'register' ? 12 : 1} maxLength={128} value={authForm.password} onChange={(event) => setAuthForm({ ...authForm, password: event.target.value })} />{authMode === 'register' && <small>{t('passwordHint')}</small>}</label>
            {authMode === 'register' && <>
              <label>{t('district')}<input autoComplete="address-level2" required={!authForm.invitationCode} minLength={2} maxLength={120} value={authForm.district} onChange={(event) => setAuthForm({ ...authForm, district: event.target.value })} /></label>
              <label>{t('invitationCode')}<input autoComplete="off" value={authForm.invitationCode} onChange={(event) => setAuthForm({ ...authForm, invitationCode: event.target.value })} /></label>
            </>}
            {error && <p className="error-message" role="alert">{error}</p>}
            <button className="button button-primary full-width" type="submit" disabled={busy}>{t(authMode === 'login' ? 'signIn' : 'createAccount')}<ArrowRight size={17} /></button>
          </form>
          <button className="text-button auth-switch" onClick={() => { setErrorKey(''); setAuthMode(authMode === 'login' ? 'register' : 'login') }}>
            {t(authMode === 'login' ? 'switchRegister' : 'switchLogin')}
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand-lockup" href="#" aria-label={t('brand')}>
          <span className="wordmark">{t('brand')}</span>
        </a>
        <div className="topbar-right">
          <button className="button button-secondary compact flow-nav" onClick={() => setScreen('flow')}>{t('processFlow')}</button>
          <div className="language-control"><Languages size={16} /><select aria-label={t('language')} value={language} onChange={(event) => changeLanguage(event.target.value as Language)}>
            {Object.entries(languageNames).map(([code, name]) => <option value={code} key={code}>{name}</option>)}
          </select></div>
          <div className="user-chip"><span className="user-avatar">{user.fullName.slice(0, 1).toLocaleUpperCase(locale)}</span><span><strong>{user.fullName}</strong><small>{roleLabel(user.role)} · {user.district}</small></span></div>
          <button className="icon-button" onClick={logout} disabled={busy} aria-label={t('logout')} title={t('logout')}><LogOut size={18} /></button>
        </div>
      </header>

      <div className="page-wrap">
        {screen === 'queue' && <section className="welcome-row">
          <div><p className="eyebrow">{t('districtQueue', { district: user.district })}</p><h1>{t('welcome', { name: user.fullName.split(' ')[0] })}</h1><p className="muted">{t('queueIntro')}</p></div>
          <button className="button button-primary" onClick={() => setShowNewCase(true)}><FilePlus2 size={17} />{t('newApplication')}</button>
        </section>}

        {error && <div className="alert alert-error" role="alert">{error}<button className="icon-button" onClick={() => setErrorKey('')} aria-label={t('cancel')}><X size={16} /></button></div>}
        {notice && <div className="alert alert-success" role="status"><CheckCircle2 size={17} />{notice}<button className="icon-button" onClick={() => setNotice('')} aria-label={t('cancel')}><X size={16} /></button></div>}
        {!user.districtVerified && <div className="alert alert-warning"><ShieldCheck size={17} />{t('districtUnverified')}</div>}

        {screen === 'queue' && <>
          <section className="stats-grid" aria-label={t('overview')}>
            <article className="stat-card"><span className="stat-icon green"><FileCheck2 size={19} /></span><span className="stat-label">{t('pending')}</span><strong>{pendingCount}</strong></article>
            <article className="stat-card"><span className="stat-icon amber"><Clock3 size={19} /></span><span className="stat-label">{t('attention')}</span><strong>{attentionCount}</strong></article>
            <article className="stat-card"><span className="stat-icon blue"><CheckCircle2 size={19} /></span><span className="stat-label">{t('approved')}</span><strong>{approvedCount}</strong></article>
            <article className="stat-card stat-sla"><span className="stat-icon sand"><Clock3 size={19} /></span><span className="stat-label">{t('deadline', { days: config.slaDays.incomeEducationSlaDays })}</span><strong>{config.slaDays.incomeEducationSlaDays}<small> {t('days')}</small></strong></article>
          </section>

          <section className="workflow-card">
            <div className="workflow-heading"><div><p className="eyebrow">{t('service')}</p><h2>{t('workflow')}</h2></div><span className="workflow-badge"><ShieldCheck size={15} />{roleLabel(user.role)}</span></div>
            <div className="workflow-steps">
              {[t('fieldVerification'), t('applicationReview'), t('authorizedDecision')].map((label, index) => <div className="workflow-step" key={label}>
                <span className="step-number">{index + 1}</span><div><strong>{label}</strong><small>{t(['fieldRole', 'reviewerRole', 'authorityRole'][index])}</small></div>
                {index < 2 && <ArrowRight className="step-arrow" size={17} />}
              </div>)}
            </div>
          </section>

          {user.role === 'admin' && <section className="admin-card">
            {pendingUsers.length > 0 && <div className="pending-users"><div><p className="eyebrow">{t('pendingApprovals')}</p><p className="muted">{t('pendingApprovalsHint')}</p></div>{pendingUsers.map((pendingUser) => <div className="pending-user-row" key={pendingUser.id}><span><strong>{pendingUser.fullName}</strong><small>{pendingUser.email} · {pendingUser.district} · {roleLabel(pendingUser.role)}</small></span><button className="button button-primary compact" disabled={busy} onClick={() => void approveUser(pendingUser.id)}>{t('approveAccount')}</button></div>)}</div>}
            <div><p className="eyebrow">{t('createInvite')}</p><p className="muted">{t('inviteDescription')}</p></div>
            <form className="invite-form" onSubmit={createInvitation}>
              <label>{t('inviteEmail')}<input type="email" required maxLength={254} value={inviteForm.email} onChange={(event) => setInviteForm({ ...inviteForm, email: event.target.value })} /></label>
              <label>{t('inviteRole')}<select value={inviteForm.role} onChange={(event) => setInviteForm({ ...inviteForm, role: event.target.value as Exclude<Role, 'admin'> })}>
                {(['field_officer', 'reviewer', 'authority'] as const).map((role) => <option value={role} key={role}>{roleLabel(role)}</option>)}
              </select></label>
              <button className="button button-secondary" disabled={busy}>{t('makeInvitation')}</button>
            </form>
            {invitationCode && <div className="invitation-code"><strong>{t('invitationCreated')}</strong><code>{invitationCode}</code><button className="text-button" onClick={() => { void navigator.clipboard.writeText(invitationCode).then(() => setNotice(t('copied'))).catch(appError) }}>{t('copyCode')}</button></div>}
            {invitations.length > 0 && <div className="invitation-list"><strong>{t('invitationList')}</strong>{invitations.slice(0, 5).map((invite) => <span key={invite.id}>{invite.email} · {roleLabel(invite.role)} · {t(invite.usedAt ? 'used' : 'open')}</span>)}</div>}
          </section>}

          <section className="queue-card queue-page">
            <div className="panel-heading"><div><h2>{t('allCases')}</h2><p className="muted">{visibleApplications.length} / {applications.length}</p></div><div className="queue-actions">{user.role === 'admin' && <label className="district-filter"><span className="sr-only">{t('districtFilter')}</span><select value={districtFilter} onChange={(event) => setDistrictFilter(event.target.value)}><option value="">{t('allDistricts')}</option>{districts.map((district) => <option value={district} key={district}>{district}</option>)}</select></label>}<button className="button button-secondary compact" onClick={() => { void loadApplications().catch(appError) }}>{t('refresh')}</button></div></div>
            <label className="search-field"><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('search')} /></label>
            <div className="filter-tabs" role="group" aria-label={t('allCases')}>
              {(['all', 'pending', 'returned', 'completed'] as const).map((value) => <button key={value} className={filter === value ? 'filter-tab active' : 'filter-tab'} onClick={() => setFilter(value)}>{t(value === 'all' ? 'allCases' : value === 'completed' ? 'approved' : value)}</button>)}
            </div>
            <div className="case-list">
              {visibleApplications.map((application) => {
                const age = getAgeDays(application.createdAt)
                const sla = application.purpose === 'education' ? config.slaDays.incomeEducationSlaDays : config.slaDays.incomeOtherSlaDays
                const overdue = application.status === 'pending' && age >= sla
                return <button className="case-row" key={application.id} onClick={() => { setNoteDraft(''); setSelectedId(application.id); setScreen('case') }}>
                  <span className={`case-avatar ${overdue ? 'avatar-overdue' : ''}`}>{application.applicantName.slice(0, 1).toLocaleUpperCase(locale)}</span>
                  <span className="case-summary"><strong>{application.applicantName}</strong><small>{application.caseNumber} · {application.village}</small></span>
                  <span className="case-stage">{stageLabels[application.stage]}</span>
                  <span className={`status-pill status-${application.status}`}>{application.status === 'pending' && application.stage === 2 ? t('awaitingDecision') : t(application.status)}</span>
                  <span className={`case-age ${overdue ? 'overdue' : ''}`}>{t('age', { count: age })}</span>
                  <ArrowRight className="case-arrow" size={16} />
                </button>
              })}
              {visibleApplications.length === 0 && <div className="empty-state"><FileText size={25} /><strong>{applications.length ? t('noResults') : t('noCases')}</strong>{!applications.length && <span>{t('noCasesHint')}</span>}</div>}
            </div>
          </section>
        </>}

        {screen === 'case' && !selected && <section className="detail-card empty-state"><FileText size={25} /><strong>{t('noCases')}</strong><span>{t('noCasesHint')}</span><button className="button button-secondary" onClick={() => setScreen('queue')}>{t('backToQueue')}</button></section>}

        {screen === 'case' && selected && <>
          <div className="screen-toolbar">
            <button className="button button-secondary compact" onClick={() => { setNoteDraft(''); setScreen('queue') }}><ArrowLeft size={16} />{t('backToQueue')}</button>
          </div>
          <section className="detail-card case-page">
            <div className="detail-top"><div><p className="eyebrow">{t('caseDetails')}</p><h2>{selected.caseNumber}</h2></div><span className={`status-pill status-${selected.status}`}>{selected.status === 'pending' && selected.stage === 2 ? t('awaitingDecision') : t(selected.status)}</span></div>
            <div className="applicant-block"><span className="applicant-avatar">{selected.applicantName.slice(0, 1).toLocaleUpperCase(locale)}</span><div><h3>{selected.applicantName}</h3><span><MapPin size={14} />{selected.village}, {selected.district}</span></div></div>
            <div className="metadata-grid"><div><span>{t('purpose')}</span><strong>{t(selected.purpose === 'education' ? 'education' : 'otherPurpose')}</strong></div><div><span>{t('annualIncome')}</span><strong>{new Intl.NumberFormat(locale, { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(selected.annualIncome)}</strong></div><div><span>{t('submitted')}</span><strong>{formatDate(selected.createdAt)}</strong></div></div>

            <div className="step-progress"><div className="step-progress-head"><strong>{t('stage', { current: selected.stage + 1 })}</strong><span>{selected.status === 'pending' ? stageLabels[selected.stage] : t(selected.status)}</span></div><div className="progress-track">{stageLabels.map((label, index) => <span key={label} className={selected.stage >= index || selected.status === 'approved' ? 'progress-segment done' : 'progress-segment'} />)}</div></div>

            {selected.stage === 2 && selected.status === 'pending' && user.role !== 'authority' && user.role !== 'admin' && <div className="decision-waiting"><strong>{t('awaitingDecision')}</strong><span>{t('waitingForAuthority')}</span></div>}

            {selected.status === 'pending' && selected.stage < 2 && roleStages[user.role].includes(selected.stage) && <div className="stage-action-top"><button className="button button-primary" disabled={busy} onClick={() => void updateApplication('/advance', { method: 'POST' })}>{t(selected.stage === 0 ? 'nextField' : 'nextReview')}<ArrowRight size={16} /></button></div>}
            <section className="detail-section"><div className="section-title"><h3>{t('checklist')}</h3></div><div className="checklist">{selected.documents.map((document, index) => {
              const checklistKey = `${selected.id}:${index}`
              const checked = checklistOverrides[checklistKey] ?? document.status === 'verified'
              return <label key={`${document.name}-${index}`} className="checklist-row">
                <input type="checkbox" checked={checked} disabled={user.role === 'admin' || user.role === 'authority'} onChange={(event) => { const nextStatus = event.target.checked ? 'verified' : 'pending'; setChecklistOverrides((current) => ({ ...current, [checklistKey]: event.target.checked })); setApplications((current) => current.map((item) => item.id === selected.id ? { ...item, documents: item.documents.map((itemDocument, itemIndex) => itemIndex === index ? { ...itemDocument, status: nextStatus } : itemDocument) } : item)); void updateApplication(`/documents/${index}`, patchBody({ status: nextStatus }), t('actionSaved')) }} />
                <span>{documentLabels[document.name] ?? document.name}</span><small>{t(checked ? 'checked' : 'notChecked')}</small>
              </label>
            })}</div></section>

            <section className="guidance-card ai-guidance-card">
              <div className="guidance-heading"><span><Sparkles size={16} /></span><div><strong>{t('aiAssistance')}</strong><small>{t('advisoryOnly')}</small></div></div>
              <div className="ai-actions"><button className="button button-secondary compact" disabled={aiBusy || !config.aiEnabled || selected.status !== 'pending'} onClick={() => void requestAiGuidance('guidance')}>
                {t(aiBusy && aiMode === 'guidance' ? 'aiGenerating' : 'getAiGuidance')}
              </button><button className="button button-primary compact" disabled={aiBusy || !config.aiEnabled || selected.status !== 'pending'} onClick={() => void requestAiGuidance('attention')}>
                {t(aiBusy && aiMode === 'attention' ? 'aiGenerating' : 'whatNeedsAttention')}
              </button></div>
              {!config.aiEnabled && <p className="ai-message" role="status">{t('aiNotConfigured')}</p>}
              {aiError?.caseId === selected.id && aiError.stage === selected.stage && <p className="ai-message" role="alert">{t(aiError.key)}</p>}
              {aiGuidance?.caseId === selected.id && aiGuidance.stage === selected.stage && <><strong className="ai-result-label">{t(aiMode === 'attention' ? 'attentionResult' : 'aiSuggestions')}</strong><ol className="ai-suggestions" aria-label={t('aiSuggestions')}>
                {aiGuidance.suggestions.map((suggestion, index) => <li key={index}>{suggestion}</li>)}
              </ol></>}
            </section>

            <section className="detail-section"><div className="section-title"><div><h3>{t('fieldNote')}</h3><p>{t('fieldNoteHint')}</p></div></div>{selected.fieldNote && <blockquote>{selected.fieldNote}</blockquote>}<form className="note-form" onSubmit={saveNote}><textarea rows={3} maxLength={2000} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} placeholder={t('fieldNotePlaceholder')} disabled={selected.status === 'approved' || selected.status === 'rejected'} /><button className="button button-secondary compact" disabled={busy || !noteDraft.trim()}>{t('saveNote')}</button></form></section>

            <section className="detail-section"><div className="section-title"><h3>{t('history')}</h3></div>{selected.history.length ? <ol className="timeline">{selected.history.slice().reverse().map((entry, index) => <li key={`${entry.createdAt}-${index}`}><span className="timeline-icon"><CheckCircle2 size={15} /></span><div><strong>{t(historyLabels[entry.kind] ?? entry.kind, { defaultValue: entry.kind.replaceAll('_', ' ') })}</strong><p>{entry.detail && <span>{entry.kind === 'document_checked' ? documentLabels[entry.detail] ?? entry.detail : entry.detail}<br /></span>}{entry.actorName} · {roleLabel(entry.actorRole)}</p><time>{formatDate(entry.createdAt)}</time></div></li>)}</ol> : <p className="muted">{t('noHistory')}</p>}</section>

            {selected.status === 'pending' && <div className="action-bar">
              {selected.stage < 2 && roleStages[user.role].includes(selected.stage) && <button className="button button-primary" disabled={busy} onClick={() => void updateApplication('/advance', { method: 'POST' })}>{t(selected.stage === 0 ? 'nextField' : 'nextReview')}<ArrowRight size={16} /></button>}
              {selected.stage === 2 && roleStages[user.role].includes(2) && <button className="button button-primary" disabled={busy} onClick={() => { setDecision(null); setDecisionReason(''); setScreen('decision') }}>{t('openDecision')}<ArrowRight size={16} /></button>}
            </div>}
            {selected.status === 'returned' && <div className="action-bar"><button className="button button-secondary" disabled={busy} onClick={() => void updateApplication('/resubmit', { method: 'POST' }, t('actionSaved'))}>{t('resubmit')}<ArrowRight size={16} /></button></div>}
          </section>
        </>}

        {screen === 'decision' && !selected && <section className="detail-card empty-state"><FileText size={25} /><strong>{t('noCases')}</strong><span>{t('noCasesHint')}</span><button className="button button-secondary" onClick={() => setScreen('queue')}>{t('backToQueue')}</button></section>}

        {screen === 'decision' && selected && <>
          <div className="screen-toolbar">
            <button className="button button-secondary compact" onClick={() => { setDecision(null); setScreen('case') }}><ArrowLeft size={16} />{t('backToCase')}</button>
          </div>
          <section className="detail-card decision-page">
            <p className="eyebrow">{t('authorizedDecision')}</p>
            <div className="detail-top"><h2>{t('confirmDecision')} · {selected.caseNumber}</h2><span className={`status-pill status-${selected.status}`}>{t(selected.status)}</span></div>
            {selected.status !== 'pending' && <div className="decision-waiting"><strong>{t(selected.status === 'approved' ? 'decisionApprove' : selected.status === 'rejected' ? 'decisionReject' : 'decisionReturn')}</strong><span>{t('decisionLocked')}</span></div>}
            <p className="muted">{t('decisionSummary')}</p>
            <div className="decision-summary">
              <div><span>{t('applicantName')}</span><strong>{selected.applicantName}</strong></div>
              <div><span>{t('purpose')}</span><strong>{t(selected.purpose === 'education' ? 'education' : 'otherPurpose')}</strong></div>
              <div><span>{t('annualIncome')}</span><strong>{new Intl.NumberFormat(locale, { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(selected.annualIncome)}</strong></div>
              <div><span>{t('checklist')}</span><strong>{t('checklistProgress', { checked: selected.documents.filter((item) => item.status === 'verified').length, total: selected.documents.length })}</strong></div>
            </div>
            <form className="stack-form decision-form" onSubmit={saveDecision}>
              <fieldset className="decision-fieldset">
                <legend>{t('yourDecision')}</legend>
                <div className="decision-options">
                  <button type="button" className={`decision-option ${decision === 'approve' ? 'active' : ''}`} aria-pressed={decision === 'approve'} onClick={() => setDecision('approve')}><CheckCircle2 size={17} />{t('approve')}</button>
                  <button type="button" className={`decision-option ${decision === 'return' ? 'active' : ''}`} aria-pressed={decision === 'return'} onClick={() => setDecision('return')}><ArrowLeft size={17} />{t('returnForInfo')}</button>
                  <button type="button" className={`decision-option decision-option-danger ${decision === 'reject' ? 'active' : ''}`} aria-pressed={decision === 'reject'} onClick={() => setDecision('reject')}><X size={17} />{t('reject')}</button>
                </div>
              </fieldset>
              {decision && decision !== 'approve' && <label>{t('decisionReason')}<textarea required rows={4} maxLength={1000} value={decisionReason} onChange={(event) => setDecisionReason(event.target.value)} placeholder={t('reasonPlaceholder')} /></label>}
              <p className="muted">{t('advisoryOnly')}</p>
              <div className="decision-actions">
                <button type="button" className="button button-secondary" onClick={() => { setDecision(null); setScreen('case') }}>{t('cancel')}</button>
                <button className={`button ${decision === 'reject' ? 'button-danger' : 'button-primary'}`} disabled={busy || !decision || (decision !== 'approve' && !decisionReason.trim())}>{t('confirmDecision')}</button>
              </div>
            </form>
          </section>
        </>}

        <footer className="page-footer">{t('footerNotice')}</footer>
      </div>

      {showNewCase && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowNewCase(false) }}>
        <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="create-title">
          <button className="icon-button modal-close" onClick={() => setShowNewCase(false)} aria-label={t('cancel')}><X size={18} /></button>
          <p className="eyebrow">{t('newApplication')}</p><h2 id="create-title">{t('caseDetails')}</h2>
          <form className="stack-form" onSubmit={createApplication}>
            <label>{t('applicantName')}<input required minLength={2} maxLength={120} value={caseForm.applicantName} onChange={(event) => setCaseForm({ ...caseForm, applicantName: event.target.value })} /></label>
            <label>{t('village')}<input required minLength={2} maxLength={120} value={caseForm.village} onChange={(event) => setCaseForm({ ...caseForm, village: event.target.value })} /></label>
            <label>{t('purpose')}<select value={caseForm.purpose} onChange={(event) => setCaseForm({ ...caseForm, purpose: event.target.value as Purpose })}><option value="education">{t('education')}</option><option value="other">{t('otherPurpose')}</option></select></label>
            <label>{t('annualIncome')}<input type="number" min="0" step="1" required value={caseForm.annualIncome} onChange={(event) => setCaseForm({ ...caseForm, annualIncome: event.target.value })} /></label>
            <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setShowNewCase(false)}>{t('cancel')}</button><button className="button button-primary" disabled={busy}>{t('createApplication')}</button></div>
          </form>
        </section>
      </div>}

    </main>
  )
}

export default App
