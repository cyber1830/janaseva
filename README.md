# Janaseva (जनसेवा)

Janaseva is a bilingual English/Hindi workflow application for district staff processing **Uttar Pradesh income-certificate applications**. It provides account-based access, a district-scoped queue, a three-stage review, auditable application history, and role-based decisions. It does not connect to e-District/eSathi or any government database.

## The problem and who it affects

Lekhpal and field staff, tehsil reviewers, and authorized revenue officers need to find pending work, see what has already been checked, record field observations, and understand who acted on a case. Paper files and disconnected status updates can make overdue applications and repeat information requests harder to spot. Applicants who need an income certificate for education, admission, or scholarships are affected when cases stall or instructions are unclear.

This is a small workflow demonstration for one service, rather than a replacement for the official application portal or a claim that every district uses the same process.

## What the application does

- Requires an account. Self-registration creates a field-officer account with access only to cases that officer creates. Administrator-issued, single-use, time-limited invitations verify the district and allow the invited officer to access shared district cases.
- Scopes application access to the signed-in officer's district.
- Starts with an empty database. Officers create records; there are no seeded or fictional applications.
- Separates the district queue, case detail, and final-decision screens. The queue shows age, status, and current step, and prioritizes overdue cases, then older cases.
- Stores checklist updates, field/review notes, decisions, and actor/time details in a persistent SQLite database.
- Requires a reason when an authorized officer returns or rejects a case. Only the authorized-officer role (or administrator) can make a final decision.
- Supports English by default and Hindi. Translation packs are kept separate so other verified regional-language packs can be added without changing workflow logic.

## Workflow

Creating a case records its receipt in the history; receipt is not an extra processing stage.

1. **Field verification** — field officer records factual field observations and completes the first handoff.
2. **Application review** — reviewer checks the illustrative checklist, records notes, and sends a complete file onward.
3. **Authorized decision** — an authorized officer approves, rejects with a reason, or returns the case with an actionable information request. Returned applications can be marked resubmitted and continue at their current step.

The checklist and routing are an illustrative workflow, not official legal guidance. Confirm the current document requirements, service rules, and competent authority locally before operational use.

## Where AI helps

Each workflow step can request three concise, step-specific suggestions from Groq. Guidance is limited to the current step and checklist statuses; those statuses are tracking markers, not evidence that files were uploaded, reviewed, or found sufficient. The application does not support document uploads. AI output is advisory only: it must not determine eligibility or approve, reject, or return an application.

The Groq request contains only the generic service name, current workflow step, checklist item statuses, and selected response language. Applicant names, villages, notes, income, and case identifiers are not sent. The API key stays on the backend; without a configured key, AI suggestions are disabled while the workflow remains usable. Because step/checklist data is still sent to an external provider, review Groq's current data-handling terms and obtain required privacy/legal approval before using this with real cases.

## Impact measurement

During a supervised pilot, compare a baseline with the first 4–8 weeks of use, by district and workflow stage:

- Median and 90th-percentile time at each step and total time to disposition.
- Number and age of applications exceeding the applicable service limit.
- Share of returns with a clear, actionable reason and repeated-return rate.
- Percentage of cases with a field note and complete action history.
- Worker time per case and applicant follow-up visits/calls, gathered through privacy-conscious sampling.

Success means fewer stale cases and avoidable repeat requests without increasing incorrect decisions or disadvantaging applicants with limited documentation or connectivity. Review results with staff and applicants before expanding; AI usage is not a success metric.

## Main technical decisions

- React, TypeScript, and Vite provide a responsive single-page interface.
- Express serves a JSON API. Node's built-in `node:sqlite` persists accounts, sessions, invitations, applications, and events without a separate database service.
- Passwords use salted scrypt hashes. Session tokens are random, stored hashed in SQLite, and sent in HttpOnly, SameSite cookies; production cookies require HTTPS.
- Roles gate workflow transitions and decisions. Application queries are district-scoped; self-asserted signup districts do not grant access to existing district data.
- The Express API calls Groq's OpenAI-compatible chat-completions endpoint. `GROQ_API_KEY` is read server-side only; requests are authenticated, rate-limited, and exclude applicant identifiers, notes, and income.
- English and Hindi resources use i18next; the only browser storage is the language preference. Application records are stored server-side.
- A database file must be placed on persistent storage when deployed. The demo does not include document uploads, government identity verification, email delivery, or official-system integration. Administrators must deliver invitation codes through a secure channel.

## Run locally

Requirements: Node.js 22.12 or later and npm.

1. Copy `.env.example` to `.env`. Add your Groq key to `GROQ_API_KEY` to enable AI assistance. The default `GROQ_MODEL` is `openai/gpt-oss-120b` and can be changed if needed. Keep the included service limits only after verifying they are current for the chosen UP service.
2. To create the first administrator, set **all four** bootstrap values in `.env`: `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` (at least 12 characters), `BOOTSTRAP_ADMIN_NAME`, and `BOOTSTRAP_ADMIN_DISTRICT`. Leave all four blank to skip bootstrap; self-registration will still create field-officer accounts. Never commit `.env`.
3. Install dependencies and start the frontend/API together:

   ```powershell
   npm install
   npm run dev
   ```

4. Open the Vite URL printed in the terminal. The development server proxies `/api` to the Express API. Sign in with the configured bootstrap administrator to invite reviewer/authority accounts, or create a field-officer account.

### Seed a complete demo flow

For a reviewer-friendly local or deployed demo, set the six `DEMO_*` credentials in `.env`, start the API once so it creates the SQLite schema, then run:

```powershell
npm run seed:demo
```

The seed script creates three real database users (field officer, reviewer, and authorized officer) and one real application, only if they do not already exist. It does not add demo data to the React UI and it never overwrites an existing case. Use the field account to complete field verification, the reviewer account to complete review, and the authority account to make the final decision. Change the demo passwords before deploying publicly.

The default SQLite file is `data/janaseva.sqlite`. Set `DATABASE_PATH` to use another location.

### Supabase / Vercel persistence

When `DATABASE_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` are present, the server uses the Supabase PostgreSQL database through the modular PostgreSQL adapter. Apply the schema once with:

```bash
npm run db:migrate
```

The server automatically selects PostgreSQL when those three variables exist; otherwise it keeps using SQLite for local offline development. Never expose `SUPABASE_SERVICE_ROLE_KEY` in browser code or commit it to Git.

To seed the three role-based demo accounts into Supabase, configure `DEMO_*_EMAIL` and `DEMO_*_PASSWORD` variables, then run:

```bash
npm run seed:demo:supabase
```

In production, set `NODE_ENV=production`, `PORT` as required by the host, serve behind HTTPS, and configure all secrets in the host's environment-variable settings.

Validate the project:

```powershell
npm run build
npm run lint
```

## Uttar Pradesh service references

- [Uttar Pradesh e-District portal](https://edistrict.up.gov.in/edistrictup/) — application status, certificate verification, CSC registration, and service information.
- [UP e-District services](https://edistrict.up.gov.in/eDistrictup/Services/services_hi.aspx) — self-declaration and service-document information.
- [UP eSathi Service Dashboard](https://esathi.up.gov.in/pmed/ServiceDashboard/SerDash.aspx) — published service timelines; the education/admission/scholarship income-certificate service has been listed with a 7-day limit and other-reason income certificates with a 15-day limit. Reconfirm current timelines before operational use.
