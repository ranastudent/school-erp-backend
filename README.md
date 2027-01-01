<div align="center">

# 🏫 School ERP — Backend API

**স্কুল ম্যানেজমেন্ট ইআরপি** · REST API for academics, attendance, fees, exams and results, leave and an AI assistant

[![CI](https://github.com/ranastudent/school-erp-backend/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/ranastudent/school-erp-backend/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)

**[🌐 Live website](https://school-erp-frontend-lvyo.onrender.com)** ·
**[⚙️ Live API health](https://school-erp-backend-s5ix.onrender.com/api/health)** ·
**[📱 Android app](https://school-erp-frontend-lvyo.onrender.com/downloads/school-erp.apk)** ·
**[🧩 Frontend repository](https://github.com/ranastudent/school-erp-frontend)**

<img src="https://raw.githubusercontent.com/ranastudent/school-erp-frontend/main/docs/screenshots/guardian-en-dues.jpg" alt="The website using this API: a guardian asks the assistant about dues" width="820">

</div>

---

## 📑 Contents

- [Live links](#-live-links)
- [About the project](#-about-the-project)
- [Features](#-features)
- [How it works](#%EF%B8%8F-how-it-works)
- [Tech stack](#-tech-stack)
- [Run it on your computer](#-run-it-on-your-computer)
- [Testing](#-testing)
- [Development workflow and deployment](#-development-workflow-and-deployment)
- [Project structure](#-project-structure)
- [API reference](#-api-reference)
- [Public demo accounts](#public-demo-accounts)
- [Seed data](#seed-data)

## 🔗 Live links

| | Link |
| --- | --- |
| ⚙️ **Backend API (this repo)** | https://school-erp-backend-s5ix.onrender.com · [health check](https://school-erp-backend-s5ix.onrender.com/api/health) |
| ⚡ **Home page (instant)** | https://school-erp-home.onrender.com |
| 🌐 **Web app (frontend)** | https://school-erp-frontend-lvyo.onrender.com |
| 📱 **Android app (APK)** | [school-erp.apk](https://school-erp-frontend-lvyo.onrender.com/downloads/school-erp.apk) · v1.0.0 · Android 8.0+ |
| 🧩 **Frontend repository** | [ranastudent/school-erp-frontend](https://github.com/ranastudent/school-erp-frontend) |

> **Free hosting:** the API runs on Render's free plan and sleeps after ~15 idle minutes; the first request then
> takes about a minute. The website shows a wake-up screen meanwhile.

**Try it without installing anything:** open the [website](https://school-erp-frontend-lvyo.onrender.com), press
**ডেমো দেখুন / View demo** and pick any role. Every demo account uses the password **`demo1234`**
(details in [Public demo accounts](#public-demo-accounts)).

## 📖 About the project

School ERP is an education management system for a Bangladeshi school, designed to grow to colleges and
universities. This repository is the **backend**: it owns the database, authentication, role-based permissions,
every business rule and the AI assistant. The [web frontend and Android app](https://github.com/ranastudent/school-erp-frontend)
only display what this API returns.

Three rules shape the design:

1. **The server decides.** The client is never trusted with IDs or roles. A guardian asking for "student X" gets
   data only if X is their own child, checked in the database.
2. **Money is never stored as a balance.** Dues are always computed as invoices − payments − approved waivers, so
   they can never drift out of sync.
3. **Rules enforce themselves.** The admit card and the result unlock automatically the moment dues reach zero; no
   staff member has to remember anything.

## ✨ Features

| Module | What it does |
| --- | --- |
| 🔐 **Auth and roles** | JWT login, with 6 roles: super admin, headmaster, teacher, accountant, student and guardian. A teacher assigned to a section is automatically its class teacher. Every route checks the caller's role, and students and guardians only ever see their own records. |
| 🌐 **Public website content** | School profile, teachers and qualifications, classes and sections, notices, past results, admission circulars, gallery, and a contact form with spam protection. Admin endpoints let staff manage all of it. |
| 📚 **Academics** | Academic years, classes, sections, subjects, teacher assignments and enrolment. |
| 🗓️ **Routine and calendar** | Weekly class routine per section, with teacher clash detection. Each teacher gets their own schedule. Yearly academic calendar with holidays and exam weeks. |
| ✅ **Attendance** | Subject teachers take daily attendance, and class teachers see their whole section's report. Students and guardians see only their own. Holidays and future dates are blocked. |
| 💰 **Fees** | Fee heads and a fee structure per class, with invoices generated for a whole class at once. Accountants record payments and issue numbered receipts. Waivers are approved by the headmaster. Dues are calculated live, never stored. Accounts dashboard totals. |
| 📝 **Exams and results** | Subject teachers enter marks, the class teacher verifies them, the headmaster publishes. GPA, grade and merit position, tabulation sheet, admit card and marksheet. |
| 🔒 **Dues auto-lock** | A student with unpaid dues gets `403 dues_pending` for their admit card and marksheet. When the dues reach zero, both unlock on the next request. No staff action is needed. |
| 🏖️ **Leave** | Teachers, students and guardians apply for leave; the headmaster approves or rejects. Class teachers can also approve for their own section. |
| 📢 **Notices and guardian portal** | Notices are targeted by role and class. Guardians see each child's profile, attendance, fees, results and routine. |
| 🤖 **AI support assistant** | Answers in Bangla or English (and understands Banglish) from live ERP data, with the same access rules as the API. Gemini picks the topic, with a built-in rules engine as fallback. Personal records are never sent to the AI model. Questions it cannot answer become support tickets for the right staff member. |
| 🎭 **Demo accounts** | One public demo account per role. Demo accounts can read, but risky writes are blocked. |
| 🧾 **Audit log** | Logins, marks changes, result publishing, payments, waivers and ticket replies are recorded. |

## ⚙️ How it works

### Architecture

```
 Website / Android app (school-erp-frontend, Next.js)
                 │  HTTPS + Authorization: Bearer <JWT>
                 ▼
 ┌────────────────────────────────────────────────────────────────┐
 │ Express 5 API (this repo)                                      │
 │                                                                │
 │  JSON body ─▶ CORS ─▶ demo guard ─▶ router                      │
 │                                      │                         │
 │            requireAuth ─▶ requireRole / requirePermission       │
 │                                      │                         │
 │            zod validation ─▶ record-level access (lib/access)   │
 │                                      │                         │
 │            business logic (fees, grading, assistant) ─▶ audit() │
 │                                      │                         │
 │            error handler ─▶ { "error": "<code>" } + HTTP status  │
 └──────────────────────────────────────┬─────────────────────────┘
                                        │ Prisma ORM
                                        ▼
                              PostgreSQL (Neon)          Google Gemini (optional)
```

### The life of a request

1. **Authentication.** `POST /api/auth/login` checks the bcrypt password hash and returns a JWT (HS256, 8 hours)
   with the user's id, role and demo flag. Every later request sends it as `Authorization: Bearer <token>`;
   `requireAuth` verifies it and loads the session.
2. **Role check.** `requireRole(...)` or `requirePermission(...)` (from `src/lib/rbac.ts`) rejects the wrong roles
   with `403 forbidden`.
3. **Validation.** The request body is parsed with a zod schema; anything malformed becomes `400 invalid_input`
   with the failing fields.
4. **Record-level access.** `src/lib/access.ts` decides *which* records the user may touch, always from the
   database: a student sees only themself, a guardian only their children, a teacher only their own sections and
   subjects. IDs sent by the client are never trusted.
5. **Business rules.** For example, fees (`src/lib/fees.ts`) compute each invoice's balance live, and grading
   (`src/lib/grading.ts`) turns marks into grades and GPA on the Bangladeshi scale.
6. **Audit.** Sensitive actions call `audit()`, which writes who did what to the `AuditLog` table.
7. **Errors.** One error handler turns every failure into `{ "error": "<code>" }` with the right status: 400, 401,
   403, 404, 409 or 429.

### Key workflows

**Fees and the dues lock**

```
fee structure (per class) ─▶ invoices for a whole class ─▶ payments / approved waivers
                                                              │
                          dues = invoices − payments − approved waivers   (computed on every request)
                                                              │
                  dues > 0 ─▶ admit card and marksheet: 403 dues_pending      dues = 0 ─▶ unlocked
```

**Exam results**

```
DRAFT: subject teachers enter marks ─▶ VERIFIED: class teacher checks the section ─▶ PUBLISHED: headmaster publishes
                                                                                      (students see results, unless dues lock them)
```

**Support questions**

```
assistant can't answer ─▶ ticket (category: fees / academic / attendance / leave / general)
    ─▶ routed: headmaster and admin see all · accountant: fees · class teacher: own section
    ─▶ reply ─▶ the asker sees it on their Support page (audited)
```

### How the AI assistant works

```
question ─▶ mask emails, phones, long numbers ─▶ topic: Gemini function calling  (or keyword rules if no key, busy, over limit)
                                                   │
                                  role module picks the handler (public · student/guardian · staff)
                                                   │
                           handler reads live data with the user's own access rules ─▶ answer text + cards
                                                   │
                                  can't answer? ─▶ handover: inquiry form (visitors) or ticket form (signed in)
```

- **Privacy by design.** The model only ever sees the user's masked question and public school text. Dues,
  attendance, marks and other personal records are read and written into the answer by code, never by the model.
- **No invented facts.** Free-form public answers must quote a public passage, and code checks every quote and
  every number of three or more digits; otherwise a person takes over.
- **Bilingual.** With `lang: "en"` every answer, card title and suggestion is in English; Bangla is the default.
- **Actions stay with the user.** The assistant can prefill a leave or ticket form, but only the user submits it.
- **Cost control.** A daily cap (`AI_DAILY_LIMIT`) and per-user rate limits; message text is not stored.

### Data model

34 Prisma models in `prisma/schema.prisma`, grouped by area:

| Area | Models |
| --- | --- |
| People and access | `Institution`, `User`, `Teacher`, `Student`, `Guardian`, `AuditLog` |
| Academic structure | `AcademicYear`, `SchoolClass`, `Section`, `Subject`, `SectionSubject`, `Enrollment` |
| Website | `Notice`, `ResultSummary`, `AdmissionInfo`, `GalleryItem`, `Inquiry` |
| Timetable | `RoutineSlot`, `CalendarEvent`, `Attendance` |
| Fees | `FeeHead`, `FeeStructure`, `Invoice`, `InvoiceItem`, `Payment`, `Waiver`, `Counter` (receipt numbers) |
| Exams | `Exam`, `ExamSection`, `Mark` |
| Leave and support | `LeaveApplication`, `SupportTicket`, `AssistantLog` |

Money is stored as integer taka. Schema changes go through Prisma migrations in `prisma/migrations/`.

## 🧱 Tech stack

| Layer | Technology |
| --- | --- |
| Runtime / framework | Node.js 22, Express 5 (ESM, TypeScript 5) |
| Database | PostgreSQL on Neon, Prisma 6 ORM and migrations |
| Auth | JWT (HS256, `jose`), bcrypt password hashing |
| Validation | zod |
| AI | Google Gemini (optional), with a built-in rules engine as fallback |
| Testing | Vitest + Supertest against a real PostgreSQL database |
| CI/CD | GitHub Actions → Render (auto-deploy, migrations and seed on every deploy) |

## 💻 Run it on your computer

### Prerequisites

- [Git](https://git-scm.com/)
- [Node.js 22](https://nodejs.org/) or newer
- PostgreSQL 15+, installed locally or through [Docker](https://www.docker.com/)

### 1. Start a database

```bash
docker run -d --name school-erp-db -e POSTGRES_USER=erp -e POSTGRES_PASSWORD=erp -e POSTGRES_DB=erp -p 5432:5432 postgres:17
```

Without Docker, create a database named `erp` in your local PostgreSQL.

### 2. Install and configure

```bash
git clone https://github.com/ranastudent/school-erp-backend.git
cd school-erp-backend
npm install
cp .env.example .env
```

Generate a secret for `AUTH_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Edit `.env`:

```dotenv
DATABASE_URL="postgresql://erp:erp@localhost:5432/erp"
AUTH_SECRET="<the secret you generated>"
SEED_DEMO_PASSWORD="any-password-for-the-sample-staff-accounts"
CORS_ORIGINS="http://localhost:3000"
PORT=4000
```

### 3. Create the tables, load sample data, start

```bash
npx prisma migrate deploy
npm run db:seed
npm run dev
```

Open http://localhost:4000/api/health; it should answer `{"ok":true,"db":"up","version":"local"}`. Try a login:

```bash
curl -X POST http://localhost:4000/api/auth/login -H "Content-Type: application/json" -d '{"username":"demo.guardian","password":"demo1234"}'
```

To use the website on top of it, follow the [frontend setup](https://github.com/ranastudent/school-erp-frontend#-run-it-on-your-computer)
with the same `AUTH_SECRET`.

### Environment variables

| Variable | Required | Purpose |
| --- | :---: | --- |
| `DATABASE_URL` | ✅ | PostgreSQL connection string |
| `AUTH_SECRET` | ✅ | 32+ random characters for signing tokens; the frontend must use the same value |
| `SEED_DEMO_PASSWORD` | ✅ for sample data | Password of the sample staff accounts; empty skips the whole seed |
| `CORS_ORIGINS` | | Allowed browser origins, comma separated |
| `PORT` | | Default `4000` |
| `DEMO_PASSWORD` · `DEMO_ACCOUNTS` | | Public demo accounts' password (default `demo1234`) · `off` disables them |
| `GEMINI_API_KEY` | | Turns on Gemini for the assistant; without it the rules engine answers |
| `GEMINI_MODELS` · `AI_DAILY_LIMIT` | | Models to try in order · daily AI request cap (default 300) |

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server with reload (`tsx watch`) |
| `npm run build` · `npm start` | Compile to `dist/` · run the compiled server |
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit and API tests (needs a migrated, seeded database) |
| `npm run db:migrate` · `npm run db:seed` | Apply migrations (`prisma migrate deploy`) · load sample data (safe to re-run) |
| `npx prisma migrate dev --name <change>` | Create a new migration after editing `prisma/schema.prisma` |

## 🧪 Testing

Tests use Vitest and Supertest against a **real PostgreSQL database**, so permissions, migrations and queries are
tested as they run in production. Every endpoint has a happy-path test, a wrong-role test (`403`) and a no-token
test (`401`).

Use a separate database for tests, because they create and change records:

```bash
docker exec school-erp-db createdb -U erp erp_test
DATABASE_URL="postgresql://erp:erp@localhost:5432/erp_test" npx prisma migrate deploy
DATABASE_URL="postgresql://erp:erp@localhost:5432/erp_test" npm run db:seed
DATABASE_URL="postgresql://erp:erp@localhost:5432/erp_test" npm test
```

Run the seed and the tests with the same `SEED_DEMO_PASSWORD` (from `.env` or the shell).

## 🔄 Development workflow and deployment

```
push to dev ──▶ GitHub Actions: fresh PostgreSQL · migrate + seed · typecheck · tests · build · smoke test
                     │
                     ├── all green ──▶ CI fast-forwards main ──▶ Render: prisma migrate deploy + seed ──▶ new version live
                     └── fails ──────▶ main stays unchanged
```

- All work goes to `dev`; nobody pushes to `main`. CI moves `main` only to a tested commit, so broken code never
  reaches the live API.
- On every deploy Render runs the migrations and the idempotent seed, then starts the server.
- `GET /api/health` returns the deployed git commit in `version`, so you can confirm exactly what is live.

## 📁 Project structure

```
src/
  server.ts            starts the HTTP server
  app.ts               Express app: middleware, routers, error handler
  routes/              one router per module: auth, public, admin-website, academics, routine, calendar,
                       attendance, fees, exams, leaves, notices, guardian, dashboard, assistant
  middleware/          requireAuth, requireRole/requirePermission, audit, rate limiting
  lib/                 rbac (roles and permissions), access (record-level checks), fees (live balances),
                       grading (GPA), session (JWT), demo (demo guard), db (Prisma client)
  assistant/           AI assistant: nlu (rules), gemini, engine, public/personal/staff handlers, format (bn/en)
prisma/
  schema.prisma        data model
  migrations/          migration history
  seed.ts              sample school and public demo accounts (idempotent)
tests/                 Vitest + Supertest API tests
```

---

# 📚 API reference

- **Auth:** `POST /api/auth/login` returns a signed JWT (HS256, 8 h). Send it as
  `Authorization: Bearer <token>`. The frontend verifies the same token with the shared `AUTH_SECRET`.
- **RBAC:** `src/lib/rbac.ts` (roles, permissions, role homes); route guards in `src/middleware/auth.ts`.
- **Tests:** Vitest unit tests + Supertest API tests against a real Postgres (`tests/`).

## API conventions

- Base URL: `https://school-erp-backend-s5ix.onrender.com` (local: `http://localhost:4000`).
- JSON in, JSON out. Signed-in routes need `Authorization: Bearer <token>`.
- Errors: `{ "error": "<code>" }`, plus extra fields for some codes.
  `400 invalid_input` (has `issues: [{ path, message }]`), `400 invalid_json`, `400 invalid_reference`,
  `401 unauthenticated`, `403 forbidden`, `403 dues_pending`, `404 not_found`, `409 already_exists`,
  `429 too_many_requests`.
- Dates: send `YYYY-MM-DD` for date-only fields, ISO strings for datetimes. Responses use ISO strings.
- Money: integer taka.
- Lists marked *paged* accept `?page=1&pageSize=20` (max 100) and return `{ items|<name>, total, page, pageSize }`.
- Role names: `SUPER_ADMIN`, `HEADMASTER`, `TEACHER`, `ACCOUNTANT`, `STUDENT`, `GUARDIAN`.
  "Class teacher" is a `TEACHER` who is `classTeacherId` of a section.

## Endpoints

### Core (phase 1)

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/health` | public | → `{ ok, db, version }` (`version` = deployed git commit) |
| POST | `/api/auth/login` | public | `{ username, password }` → `{ token, expiresIn, user: { id, name, role, classTeacher, home } }` |
| GET | `/api/auth/me` | signed in | → `{ user: { id, name, role, username, phone, email, classTeacher } }` |
| GET | `/api/dashboard/admin` | SUPER_ADMIN | → `{ classes, sections, subjects, usersByRole: [{ role, count }] }` |
| GET | `/api/dashboard/headmaster` | HEADMASTER | → `{ students, sections, teachers: [...] }` |
| GET | `/api/dashboard/teacher` | TEACHER | → `{ designation, qualification, subjects: [...], classTeacherOf: [...] }` |
| GET | `/api/dashboard/accounts` | ACCOUNTANT | → `{ students, ...fees summary }` (see Fees) |
| GET | `/api/dashboard/student` | STUDENT | → `{ studentNo, className, section, roll, academicYear, guardian }` |
| GET | `/api/dashboard/guardian` | GUARDIAN | → `{ children: [{ id, name, className, section, roll }] }` |

### Public website (phase 2) — no login

| Method | Path | Request → Response |
| --- | --- | --- |
| GET | `/api/public/institution` | → `{ institution: { name, nameBn, eiin, address, phone, email, website, logoUrl, establishedYear, about, aboutBn, mission, vision, headMessage } }` |
| GET | `/api/public/teachers` | → `{ teachers: [{ id, name, designation, qualification, experienceYrs, bio, photoUrl, subjects: string[] }] }` (only `showOnWebsite`) |
| GET | `/api/public/classes` | → `{ classes: [{ id, name, level, sections: [{ id, name, room, classTeacher, students }] }] }` |
| GET | `/api/public/notices` | *paged* → `{ notices: [{ id, title, body, pinned, attachmentUrl, publishedAt }], total, page, pageSize }` (public, published, not expired; pinned first) |
| GET | `/api/public/notices/:id` | → `{ notice }` · 404 if not public |
| GET | `/api/public/results` | → `{ results: [{ id, year, examName, className, appeared, passed, gpa5, passRate, note }] }` |
| GET | `/api/public/admission` | → `{ admissions: [{ id, title, session, classes, description, requirements, applicationFee, seats, opensOn, closesOn, isOpen, contactPhone }] }` (open only) |
| GET | `/api/public/gallery?album=` | → `{ items: [{ id, title, imageUrl, caption, album, sortOrder, takenOn }], albums: [{ album, count }] }` |
| POST | `/api/public/inquiries` | `{ name, phone, email?, subject, message, website? }` → `201 { inquiry: { id, createdAt } }`. `website` is a honeypot: must be empty. Limited to 5 per 10 min per IP (`429`). |

### Website admin (phase 2)

Roles: SUPER_ADMIN, HEADMASTER. Everyone else `403`, no token `401`.

| Method | Path | Request → Response |
| --- | --- | --- |
| PUT | `/api/admin/institution` | any subset of the public institution fields → `{ institution }` |
| GET | `/api/admin/teachers` | → `{ teachers: [{ id, name, isActive, designation, qualification, experienceYrs, bio, photoUrl, showOnWebsite, joinedOn }] }` |
| PATCH | `/api/admin/teachers/:id` | `{ designation?, qualification?, experienceYrs?, bio?, photoUrl?, showOnWebsite? }` → `{ teacher }` |
| GET / POST | `/api/admin/notices` | *paged* list → `{ items, total, page, pageSize }` · create `{ title, body, isPublic=true, pinned=false, audience: Role[]=[], classId?, attachmentUrl?, publishedAt?, expiresAt? }` → `201 { notice }` |
| GET / PATCH / DELETE | `/api/admin/notices/:id` | → `{ notice }` · partial update → `{ notice }` · → `204` |
| GET / POST | `/api/admin/results` | *paged* · create `{ year, examName, className?, appeared, passed, gpa5=0, note? }` → `201 { result }` (409 on same year+examName) |
| GET / PATCH / DELETE | `/api/admin/results/:id` | `{ result }` |
| GET / POST | `/api/admin/admission` | *paged* · create `{ title, session, classes, description, requirements?, applicationFee=0, seats?, opensOn?, closesOn?, isOpen=true, contactPhone? }` → `201 { admission }` |
| GET / PATCH / DELETE | `/api/admin/admission/:id` | `{ admission }` |
| GET / POST | `/api/admin/gallery` | *paged* · create `{ title, imageUrl, caption?, album="General", sortOrder=0, takenOn? }` → `201 { item }` (`imageUrl`: http(s) URL or `/path`) |
| GET / PATCH / DELETE | `/api/admin/gallery/:id` | `{ item }` |
| GET | `/api/admin/inquiries?status=NEW\|READ\|RESOLVED` | *paged* → `{ items: [{ id, name, phone, email, subject, message, status, note, createdAt }], ... }` |
| PATCH | `/api/admin/inquiries/:id` | `{ status?, note? }` → `{ inquiry }` |
| DELETE | `/api/admin/inquiries/:id` | → `204` |

### Academics (phase 3)

`staff` = SUPER_ADMIN, HEADMASTER, TEACHER, ACCOUNTANT. `manage` = SUPER_ADMIN, HEADMASTER (`academics.manage`).

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/academics/years` | signed in | → `{ years: [{ id, name, startsOn, endsOn, isCurrent }] }` |
| POST | `/api/academics/years` | manage | `{ name, startsOn, endsOn, isCurrent=false }` → `201 { year }` |
| GET | `/api/academics/classes` | staff | → `{ classes: [{ id, name, level, sections: [{ id, name, room, classTeacher: { id, name } \| null }] }] }` |
| POST | `/api/academics/classes` | manage | `{ name, level }` → `201 { class }` |
| POST | `/api/academics/classes/:id/sections` | manage | `{ name, room?, classTeacherId? }` → `201 { section }` |
| GET | `/api/academics/sections/:id` | staff | → `{ section: { id, name, room, class: { id, name, level }, classTeacher, subjects: [{ subjectId, code, name, teacher: { id, name } \| null }] } }` |
| PATCH | `/api/academics/sections/:id` | manage | `{ name?, room?, classTeacherId? }` → `{ section }` (a new class teacher gets class-teacher rights on next login) |
| PUT | `/api/academics/sections/:id/subjects` | manage | `{ subjects: [{ subjectId, teacherId? }] }` → `{ ok }` (replaces assignments) |
| GET | `/api/academics/sections/:id/students` | SUPER_ADMIN, HEADMASTER, ACCOUNTANT, TEACHER of that section | → `{ students: [{ studentId, studentNo, name, roll }] }` (current year) |
| GET | `/api/academics/subjects` | signed in | → `{ subjects: [{ id, name, code }] }` |
| POST | `/api/academics/subjects` | manage | `{ name, code }` → `201 { subject }` |
| GET | `/api/academics/teachers` | staff | → `{ teachers: [{ id, name, designation }] }` |

### Online payment (SSLCommerz)

A student or guardian pays an invoice online; SSLCommerz sends the browser back and also calls the IPN. Either
callback makes the API ask SSLCommerz's **validation API** (server to server, with the store password); only a
`VALID` answer with the same transaction id, amount and currency records a normal `Payment` with a receipt, so dues
and the admit-card/result lock update at once. Recording is idempotent: the return and the IPN never make two
receipts. The payment method is taken from the gateway's card type (bKash, Nagad, card, bank…).

Switched on by `SSLCZ_STORE_ID` and `SSLCZ_STORE_PASSWORD` (sandbox unless `SSLCZ_LIVE=true`). Public demo
accounts may pay in the sandbox; their payments are undone after 30 minutes so the demo keeps its dues.

| Method | Path | Auth | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/payments/online/config` | signed in | → `{ enabled, sandbox, gateway, minAmount, demoRevertMinutes }` |
| POST | `/api/payments/online/init` | STUDENT own, GUARDIAN child | `{ invoiceId, amount? }` (default: the whole due) → `201 { tranId, url, sandbox }`; send the browser to `url` · `409 nothing_due`, `400 overpayment \| amount_too_small`, `503 online_payment_disabled` |
| GET | `/api/payments/online/:tranId` | the payer's side or staff | → `{ payment: { tranId, status, amount, method, receiptNo, sandbox, isDemo, failReason, invoice } }` |
| POST | `/api/payments/sslcommerz/return/:result` | gateway (form post) | `success \| fail \| cancel` → `303` to `<web app>/dashboard/fees?tran=…` |
| POST | `/api/payments/sslcommerz/ipn` | gateway (form post) | → `{ ok: true }` |

### People: students, guardians, teachers

SUPER_ADMIN and HEADMASTER (`users.manage`). New accounts get a random one-time password and must change it at first sign-in. Passwords appear **once**, in the response `credentials: [{ role, name, username, password }]`, and are stored only as bcrypt hashes. Usernames: students `s2027001` (= student number), teachers `t2027001`, guardians `g<phone>`. A guardian is matched by phone, so siblings share one guardian account.

| Method | Path | Request → Response |
| --- | --- | --- |
| GET | `/api/people/students?sectionId=&q=&status=active\|inactive\|all` | *paged* → `{ items: [{ id, userId, studentNo, name, username, phone, isActive, pendingFirstLogin, enrollment: { className, sectionName, roll } \| null, guardian }], year }` |
| POST | `/api/people/students` | `{ name, sectionId, roll?, dob?, gender?, address?, phone?, guardian?: { name?, phone, relation? } }` → `201 { student, credentials }` · `400 roll_taken \| unknown_section \| invalid_phone …` (roll defaults to the next free one) |
| POST | `/api/people/students/import/preview` | `{ rows: [{ name, class, section, roll?, dob?, gender?, address?, phone?, guardianName?, guardianPhone?, guardianRelation? }], sectionId? }` (max 500) → `{ valid, invalid, rows: [{ line, name, className, sectionName, roll, errors[] }] }`. Saves nothing; demo accounts may call it |
| POST | `/api/people/students/import` | same body → `201 { created, credentials }`, all or nothing · `400 import_has_errors` with the row report |
| PATCH | `/api/people/students/:id` | `{ name?, phone?, dob?, gender?, address?, isActive?, sectionId?, roll?, guardian? }` → `{ ok, credentials }` (moves the current-year enrollment; `409 roll_taken`) |
| POST | `/api/people/promote` | `{ fromSectionId, toSectionId, toYearId, exclude?: studentId[] }` → `{ promoted, skipped }` (keeps roll order; students already in the new year are skipped) |
| GET | `/api/people/teachers?status=` | → `{ items: [{ id, userId, name, username, phone, email, isActive, pendingFirstLogin, designation, qualification, experienceYrs, classTeacherOf[], subjectCount }] }` |
| POST | `/api/people/teachers` | `{ name, designation, qualification, experienceYrs?, phone?, email?, showOnWebsite? }` → `201 { teacher, credentials }` · `409 phone_in_use` |
| PATCH | `/api/people/teachers/:id` | `{ name?, designation?, qualification?, experienceYrs?, phone?, email?, isActive?, showOnWebsite? }` → `{ ok }` (deactivating also hides them on the website) |
| POST | `/api/people/users/:id/reset-password` | → `{ credentials }` for a student, guardian, teacher or accountant (`409 demo_account`) |

### Class routine (phase 3)

`dayOfWeek`: 0 = Sunday … 6 = Saturday. Times `"HH:MM"`.
Slot shape: `{ id, dayOfWeek, periodNo, startTime, endTime, room, subject: { id, code, name } | null, teacher: { id, name } | null, section: { id, name, className } }`.

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/routine/sections/:id` | staff; STUDENT own section; GUARDIAN child's section | → `{ section: { id, name, className, room }, slots: Slot[] }` |
| GET | `/api/routine/me` | TEACHER → `{ slots }` (own timetable, all sections) · STUDENT → `{ section, slots }` · GUARDIAN → `{ children: [{ studentId, section, slots }] }` | others `403` |
| PUT | `/api/routine/sections/:id` | manage | `{ slots: [{ dayOfWeek, periodNo, startTime, endTime, subjectId?, teacherId?, room? }] }` → same as GET (replaces the week). `400 duplicate_period`, `400 overlapping_periods`, `409 teacher_conflict { conflicts: [{ teacherId, dayOfWeek, periodNo, busyIn, busyTime }] }` |

### Academic calendar (phase 3)

Event shape: `{ id, title, description, type: HOLIDAY|EXAM|EVENT|MEETING|OTHER, startsOn, endsOn, isPublic }` (dates `YYYY-MM-DD`).

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/public/calendar?year=2027&type=` | public | → `{ year: { id, name, startsOn, endsOn }, events: Event[] }` (public events; default = current year) |
| GET | `/api/calendar?year=&type=` | signed in | same, including non-public events |
| POST | `/api/calendar` | manage | `{ title, description?, type="EVENT", startsOn, endsOn?=startsOn, isPublic=true, academicYearId?=current }` → `201 { event }` |
| PATCH | `/api/calendar/:id` | manage | partial → `{ event }` |
| DELETE | `/api/calendar/:id` | manage | → `204` |

### Attendance (phase 3)

Statuses: `PRESENT`, `ABSENT`, `LATE`, `LEAVE`. `percent` = (present + late) / marked days.
Summary shape: `{ present, absent, late, leave, total, percent }`.

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/attendance/sections/:id?date=YYYY-MM-DD` | SUPER_ADMIN, HEADMASTER, TEACHER who teaches in / is class teacher of the section | → `{ date, holiday, students: [{ studentId, studentNo, name, roll, status \| null, remark }] }` (default date = today, Asia/Dhaka) |
| PUT | `/api/attendance/sections/:id` | same | `{ date, records: [{ studentId, status, remark? }] }` → `{ date, saved }` (upsert). `400 future_date`, `400 student_not_in_section`, `409 holiday` |
| GET | `/api/attendance/sections/:id/report?from&to` | SUPER_ADMIN, HEADMASTER, class teacher of the section | → `{ from, to, daysMarked, students: [{ studentId, studentNo, name, roll, ...Summary }] }` (default range = current academic year) |
| GET | `/api/attendance/me?from&to` | STUDENT | → `{ studentId, from, to, summary: Summary, records: [{ date, status, remark }] }` |
| GET | `/api/attendance/students/:studentId?from&to` | GUARDIAN (own child), class teacher, SUPER_ADMIN, HEADMASTER, the student | same as `/me` |

### Fees (phase 4)

Dues are computed on every request: **due = Σ invoices (not cancelled) − Σ payments − Σ approved waivers**.
`view` = SUPER_ADMIN, HEADMASTER, ACCOUNTANT (`fees.view`). `manage` = ACCOUNTANT (`fees.manage`).
Payment methods: `CASH`, `BKASH`, `NAGAD`, `ROCKET`, `BANK`, `CARD`, `OTHER`.

Invoice shape: `{ id, invoiceNo, title, issuedOn, dueOn, cancelledAt, student: { id, studentNo, name }, items: [{ id, description, amount, feeHead: { code, name } | null }], amount, paid, waived, due, status: UNPAID|PARTIAL|PAID|CANCELLED, overdue }`.
Receipt shape: `{ receiptNo, paidOn, amount, method, reference, receivedBy, institution: { name, nameBn, address, phone, logoUrl }, student: { id, studentNo, name, className, section, roll }, invoice: { id, invoiceNo, title, amount, paid, waived, due, status } }`.
Statement shape: `{ studentId, totals: { invoiced, paid, waived, due }, invoices: Invoice[] }`.

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/fees/heads` | view | → `{ heads: [{ id, code, name, description, isActive }] }` |
| POST | `/api/fees/heads` | manage | `{ code, name, description?, isActive=true }` → `201 { head }` |
| PATCH | `/api/fees/heads/:id` | manage | partial → `{ head }` |
| GET | `/api/fees/structure?classId=&academicYearId=` | view | → `{ academicYear: { id, name }, items: [{ id, classId, className, feeHeadId, feeHead: { code, name }, amount }] }` |
| PUT | `/api/fees/structure` | manage | `{ classId, academicYearId?, items: [{ feeHeadId, amount }] }` → `{ ok }` (replaces that class/year) |
| POST | `/api/fees/invoices` | manage | `{ studentId, title, dueOn, items: [{ feeHeadId?, description, amount }] }` → `201 { invoice }` |
| POST | `/api/fees/invoices/generate` | manage | `{ classId, title, dueOn, feeHeadIds? }` → `201 { created, skipped, amountPerStudent }` (one invoice per enrolled student from the structure; same title is skipped) |
| GET | `/api/fees/invoices?studentId=&classId=&status=` | view | *paged* → `{ items: Invoice[], total, page, pageSize }` |
| GET | `/api/fees/invoices/:id` | view; STUDENT own; GUARDIAN child | → `{ invoice: Invoice & { payments: [{ id, receiptNo, amount, method, reference, paidOn }], waivers: [{ id, amount, reason, status, decidedAt }] } }` |
| POST | `/api/fees/invoices/:id/cancel` | manage | `{ reason }` → `{ ok }` · `409 has_payments`, `409 already_cancelled` |
| POST | `/api/fees/payments` | manage | `{ invoiceId, amount, method, reference?, paidOn? }` → `201 { receipt }` · `400 overpayment { due }`, `409 invoice_cancelled` |
| GET | `/api/fees/payments?from=&to=&method=&studentId=` | view | *paged* → `{ items: [{ id, receiptNo, amount, method, reference, paidOn, invoice: { invoiceNo, title }, student: { id, studentNo, name }, receivedBy }], totalAmount, total, page, pageSize }` |
| GET | `/api/fees/receipts/:receiptNo` | view; STUDENT own; GUARDIAN child | → `{ receipt }` |
| POST | `/api/fees/waivers` | ACCOUNTANT, HEADMASTER | `{ invoiceId, amount, reason }` → `201 { waiver }` (status `PENDING`; does not change dues yet) · `400 exceeds_due { due }` |
| GET | `/api/fees/waivers?status=PENDING\|APPROVED\|REJECTED` | view | → `{ items: [{ id, amount, reason, status, createdAt, decidedAt, decisionNote, invoice: { id, invoiceNo, title, amount }, student: { id, studentNo, name }, requestedBy, decidedBy }] }` |
| POST | `/api/fees/waivers/:id/approve` | HEADMASTER | `{ note? }` → `{ waiver }` · `409 already_decided`, `409 exceeds_due` |
| POST | `/api/fees/waivers/:id/reject` | HEADMASTER | `{ note? }` → `{ waiver }` |
| GET | `/api/fees/dues?classId=&sectionId=` | view | → `{ items: [{ studentId, studentNo, name, className, section, roll, invoiced, paid, waived, due }], totalDue }` (only `due > 0`, current year) |
| GET | `/api/fees/me` | STUDENT | → Statement |
| GET | `/api/fees/students/:studentId` | view; STUDENT own; GUARDIAN child | → Statement |
| GET | `/api/fees/summary` | view | → `{ invoiced, invoiceCount, collected, paymentCount, waived, outstanding, collectedToday, collectedThisMonth, studentsWithDues, pendingWaivers, byMethod: [{ method, amount, count }], recentPayments: [{ receiptNo, amount, method, paidOn, student }] }` |

`GET /api/dashboard/accounts` (ACCOUNTANT) now returns `{ students, ...summary }`.

### Exams & results (phase 5)

Workflow per (exam, section): `DRAFT` → subject teachers enter marks → class teacher **verify** → `VERIFIED` (marks locked) →
headmaster **publish** → `PUBLISHED`. Headmaster can **return** to `DRAFT` with a note; the class teacher can **unverify** before publishing.

Grading (percentage of `fullMarks`): 80+ A+ (5), 70 A (4), 60 A- (3.5), 50 B (3), 40 C (2), `passMarks`(33)+ D (1), below F (0).
GPA = average subject point (2 decimals). Any F or absent → GPA 0.00, grade F. Position: passed first, then GPA, then total marks.

**Dues lock:** `admit-card` and `marksheet` check the student's dues on every request. While `due > 0` they return
`403 { "error": "dues_pending", "due": <taka> }`, for every caller. When dues reach zero they work again on the next request (no flag to reset).

`:studentId` may be `me` for a signed-in STUDENT. Per-student access: the student, their GUARDIAN, the class teacher, SUPER_ADMIN, HEADMASTER.

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/exams?year=` | signed in | → `{ exams: [{ id, name, academicYearId, startsOn, endsOn, fullMarks, passMarks, instructions }] }` |
| POST | `/api/exams` | SUPER_ADMIN, HEADMASTER | `{ name, startsOn, endsOn, fullMarks=100, passMarks=33, instructions?, academicYearId? }` → `201 { exam }` |
| GET | `/api/exams/:examId` | signed in | → `{ exam }` |
| PATCH | `/api/exams/:examId` | SUPER_ADMIN, HEADMASTER | partial → `{ exam }` (`409 marks_exist` when changing marks settings after entry) |
| DELETE | `/api/exams/:examId` | SUPER_ADMIN, HEADMASTER | → `204` · `409 marks_exist` |
| GET | `/api/exams/:examId/sections/:sectionId` | SUPER_ADMIN, HEADMASTER, TEACHER of the section | → `{ examId, sectionId, status, verifiedAt, publishedAt, returnNote, students, complete, subjects: [{ subjectId, code, name, teacher, entered, total }] }` |
| GET | `/api/exams/:examId/sections/:sectionId/subjects/:subjectId/marks` | subject teacher, class teacher, SUPER_ADMIN, HEADMASTER | → `{ exam, status, editable, students: [{ studentId, studentNo, name, roll, marks, absent }] }` |
| PUT | `/api/exams/:examId/sections/:sectionId/subjects/:subjectId/marks` | the TEACHER assigned to that subject in that section | `{ marks: [{ studentId, marks?, absent=false }] }` → `{ saved }` · `409 marks_locked`, `400 marks_exceed_full_marks`, `400 student_not_in_section` (audited with before/after) |
| POST | `/api/exams/:examId/sections/:sectionId/verify` | class teacher of the section | → section status · `409 marks_incomplete { missing: [{ subjectId, code, missing }] }`, `409 invalid_status` |
| POST | `/api/exams/:examId/sections/:sectionId/unverify` | class teacher | → section status (VERIFIED → DRAFT) |
| POST | `/api/exams/:examId/sections/:sectionId/publish` | HEADMASTER | → section status (VERIFIED → PUBLISHED) |
| POST | `/api/exams/:examId/sections/:sectionId/return` | HEADMASTER | `{ note }` → section status (VERIFIED/PUBLISHED → DRAFT) |
| GET | `/api/exams/:examId/sections/:sectionId/results` | class teacher, SUPER_ADMIN, HEADMASTER | → `{ exam, status, summary: { students, passed, gpa5 }, students: [{ studentId, studentNo, name, roll, subjects: [{ subjectId, code, name, marks, absent, grade, point }], totalMarks, fullTotal, gpa, grade, passed, position }] }` (any status) |
| GET | `/api/exams/:examId/admit-card/:studentId` | per-student access · **dues-locked** | → `{ admitCard: { institution, exam, student: { id, studentNo, name, className, section, roll, academicYear }, subjects: [{ code, name }], issuedAt } }` · `404 not_enrolled_for_exam` |
| GET | `/api/exams/:examId/marksheet/:studentId` | per-student access · **dues-locked** | → `{ marksheet: { institution, exam, student, subjects: [...], totalMarks, fullTotal, gpa, grade, passed, position, sectionSize, publishedAt } }` · `404 result_not_published` |
| GET | `/api/exams/students/:studentId/overview` | per-student access | → `{ studentId, due, locked, exams: [{ ...exam, resultPublished, admitCardAvailable, marksheetAvailable }] }` (never locked; use it to show the lock banner) |

### Leave applications (phase 6)

Types: `SICK`, `CASUAL`, `FAMILY`, `OTHER`. Status: `PENDING` → `APPROVED` / `REJECTED`, or `CANCELLED` by the applicant.
Leave shape: `{ id, type, fromDate, toDate, days, reason, status, applicant: { id, name, role }, student: { id, studentNo, name } | null, sectionId, decidedBy, decidedAt, decisionNote, createdAt }`.

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| POST | `/api/leaves` | TEACHER, STUDENT, GUARDIAN | `{ type="OTHER", fromDate, toDate, reason, studentId? }` (GUARDIAN must send own child's `studentId`) → `201 { leave }` · `400 invalid_range`, `400 too_long` (> 60 days), `409 overlapping_leave` |
| GET | `/api/leaves/mine` | signed in | → `{ items: Leave[] }` (student: leaves for them, incl. those filed by guardian; guardian: own + children's) |
| GET | `/api/leaves?status=&kind=staff\|student` | HEADMASTER (all); class teacher (student leaves of own sections) | → `{ items: Leave[] }` |
| POST | `/api/leaves/:id/approve` | same scope as above | `{ note? }` → `{ leave }` · `403 cannot_decide_own`, `409 already_decided` |
| POST | `/api/leaves/:id/reject` | same scope as above | `{ note? }` → `{ leave }` |
| POST | `/api/leaves/:id/cancel` | the applicant | → `{ leave }` (only while `PENDING`) |

### Notices feed (phase 6)

Notices are created at `/api/admin/notices` (SUPER_ADMIN, HEADMASTER) with `audience: Role[]` (empty = every role) and
`classId` (null = every class); `isPublic` also shows it on the website. The feed shows a notice when the user's role is in
`audience` (or it is empty) and, for STUDENT/GUARDIAN, when `classId` is null or the (child's) current class. Staff see every class.

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/notices` | signed in | *paged* → `{ notices: [{ id, title, body, pinned, isPublic, audience, classId, className, attachmentUrl, publishedAt, expiresAt }], total, page, pageSize }` |
| GET | `/api/notices/:id` | signed in | → `{ notice }` · 404 if not targeted at this user |

### Guardian portal (phase 6)

All routes: GUARDIAN only. A child id that is not the guardian's own child → `403`.

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/guardian/children` | `{ children: Child[] }` where Child = `{ id, name, studentNo, dob, gender, className, section, sectionId, roll, academicYear, classTeacher: { name, phone } \| null, due, attendance: Summary }` |
| GET | `/api/guardian/children/:id` | `{ child: Child }` |
| GET | `/api/guardian/children/:id/attendance?from&to` | same as `/api/attendance/me` |
| GET | `/api/guardian/children/:id/fees` | Statement (see Fees) |
| GET | `/api/guardian/children/:id/results` | same as `/api/exams/students/:id/overview` (`locked`, `due`, exams with availability) |
| GET | `/api/guardian/children/:id/routine` | `{ section, slots }` |

Admit card / marksheet for a child: `/api/exams/:examId/admit-card/:childId` and `/api/exams/:examId/marksheet/:childId` (dues-locked).

### Account (phase 6)

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| POST | `/api/auth/change-password` | signed in | `{ currentPassword, newPassword }` (8–128 chars) → `{ ok }` · `400 invalid_current_password`, `400 same_password`, `400 invalid_input`. Clears `mustChangePwd`; existing tokens stay valid until they expire. |

`POST /api/auth/login` also returns `user.mustChangePwd`.

### AI support assistant

The assistant answers in Bangla, English or Banglish from **live ERP data**, with the same access rules as the API.
Understanding: Gemini when `GEMINI_API_KEY` is set (models in `GEMINI_MODELS`, default
`gemini-3.5-flash-lite,gemini-3.1-flash-lite`; daily cap `AI_DAILY_LIMIT`, default 300), otherwise — or when the AI is busy,
over the cap or wrong — a built-in keyword engine. **Privacy:** the model only sees the user's own words (emails, phones,
long numbers masked) and public school text. Personal records (dues, attendance, marks…) are never sent to it: code writes
those answers. Free-form public answers must quote a public passage; code checks every quote and every 3+ digit number,
otherwise a person takes over. Message text is not stored; `AssistantLog` keeps only topic, engine and handover.

Language: `lang: "en"` makes the assistant write its answer text, card titles and suggestions in English (default
`"bn"`, Bangla, with Bangla digits). Data from the database — names, notice titles, subjects — is shown as stored.

Reply shape:
`{ reply: { text, topic, engine: "gemini"|"rules", handover, cards: Card[], sources: [{ label, href? }], suggestions: string[] } }`.
Card types: `{ type: "table", title, rows: [label, value][] }`, `{ type: "list", title, items: string[] }`,
`{ type: "link", label, href }`, `{ type: "inquiry_form", prefill: { subject, message } }` (submit to `POST /api/public/inquiries`).

| Method | Path | Roles | Request → Response |
| --- | --- | --- | --- |
| GET | `/api/assistant/status` | public | → `{ engine }` |
| POST | `/api/assistant/public/chat` | public (30 / 10 min / IP) | `{ message (1–1000), history?: [{ role: "user"\|"assistant", text }] (max 12), lang?: "bn"\|"en" }` → `{ reply }` |
| POST | `/api/assistant/chat` | signed in (60 / 10 min / user) | `{ message, history?, studentId?, lang? }` → `{ reply }` |
| POST | `/api/assistant/tickets` | signed in (20 / h) | `{ message (3–2000), subject?, category?: GENERAL\|FEES\|ACADEMIC\|ATTENDANCE\|LEAVE, studentId? }` → 201 `{ ticket }`. Student: always self; guardian: own child only (else 403) |
| GET | `/api/assistant/tickets/mine` | signed in | → `{ items }` (own tickets with status and reply) |
| GET | `/api/assistant/tickets?status=` | HM/admin: all · accountant: FEES · class teacher: own sections (else 403) | → `{ items: [ticket + askedBy {name, role} + student] }` |
| POST | `/api/assistant/tickets/:id/reply` | same scope (outside it → 404) | `{ reply (2–2000) }` → `{ ticket }` status ANSWERED; 409 if closed; audited |
| POST | `/api/assistant/tickets/:id/close` | same scope | → `{ ticket }` status CLOSED; audited |
| GET | `/api/assistant/usage` | HEADMASTER, SUPER_ADMIN | last 30 days: `{ total, handovers, byTopic, byEngine }` (no message text) |

**Step 2 — students and guardians** (`src/assistant/personal.ts`). Signed-in students/guardians also get:
dues (live statement, unpaid invoices, last receipt), attendance (year summary or a named day), routine (today/tomorrow/weekday),
exams, admit card and result — **dues lock**: while a student owes anything the assistant explains the lock and the amount and
never shows marks — notices for the user, leave apply (a `leave_form` card the user submits to `POST /api/leaves`; the assistant
never submits), leave status, class teacher. A guardian gets every own child, or one child picked by `studentId` (checked against
own children, a foreign id is ignored) or by name in the message. Anything else → `ticket_form` card
(`{ type: "ticket_form", prefill: { subject, message, category, studentId? } }`). With Gemini on, only the masked question
goes to the model for topic choice; every personal answer is built by code and never sent to the AI.

**Step 3 — staff** (`src/assistant/staff.ts`). Teacher: own classes today / on a weekday, attendance still to take in own
sections, marks still to enter (per subject, DRAFT exams), class-teacher approvals (student leave, result verification),
own leave form/status, open tickets of own sections. Accountant: collection today/month/by method, dues overview with the
largest dues, pending waivers, FEES tickets. Headmaster/admin: approvals (leave, waivers, VERIFIED results awaiting publish),
today's attendance per section, collection, dues, new website inquiries, open tickets. Staff topics are only offered to
those roles (a teacher asking about collection gets no money figures).

Step 1 (website) topics: greeting, admission, fees (class fee structure), holidays, calendar, exams, notices, contact,
about, teachers, classes, results summary, gallery, "talk to a person" → inquiry form.

## Public demo accounts

So anyone (e.g. a recruiter) can try every role without personal details, the seed creates one account per role with
one shared password (default `demo1234`, env `DEMO_PASSWORD`), listed by `GET /api/public/demo-accounts` and shown on
the login page:

| Username | Role | Demo data |
|---|---|---|
| `demo.admin` | SUPER_ADMIN | everything |
| `demo.headmaster` | HEADMASTER | approvals, attendance, results |
| `demo.teacher` | TEACHER | class teacher of Class 8-A, teaches all its subjects |
| `demo.accountant` | ACCOUNTANT | collection and dues |
| `demo.student` | STUDENT | রাহিম হাসান, 8-A, January paid, Half Yearly result published |
| `demo.guardian` | GUARDIAN | রাহিম and সুমাইয়া (`demo.student2`, owes January → dues lock), a pending leave, an open question |

Demo users are `User.isDemo`; their token carries `demo: true`. `demoGuard` (`src/lib/demo.ts`) lets them read what their
role can read but allows only these writes: assistant chat, support tickets (ask / reply / close), leave apply /
approve / reject / cancel, attendance marking. Anything else → 403 `{ "error": "demo_read_only" }` (no password change,
no payments, no website or user changes). The seed resets their password on every deploy. `DEMO_ACCOUNTS=off` hides the
list and refuses demo logins. The shared password never opens a non-demo account.

## Seed data

Demo accounts (password = `SEED_DEMO_PASSWORD`): `admin`, `headmaster`, `accountant`,
`teacher1` (class teacher of Class 9-A), `teacher2`, `student1`, `student2`, `guardian1`.

Seeded demo data (idempotent, created only when missing):
- Class 9-A: `teacher1` teaches BAN + MATH and is class teacher; `teacher2` teaches ENG + SCI. Weekly routine (Sat–Thu, 4 periods).
- 2027 academic calendar with holidays and exam weeks; website notices, results summary, admission and gallery.
- Fees: heads ADM/TUI/EXM, structure for every class; "January 2027 tuition" invoice for both students —
  **student1 has paid, student2 still owes**, so student2's admit card / marksheet return `403 dues_pending` until paid.
- Exam "Half Yearly 2027" with marks for 9-A, already `PUBLISHED`.
- Targeted notices (Class 9 students/guardians; teachers) and one pending teacher leave.

## 👤 Author

**Reduanul Islam** · [@ranastudent](https://github.com/ranastudent)
