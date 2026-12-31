# School ERP — Backend API

REST API for the School ERP. The web frontend lives in
[ranastudent/school-erp](https://github.com/ranastudent/school-erp).

- Stack: Node 22 · Express 5 · TypeScript · Prisma 6 · PostgreSQL (Neon)
- Auth: `POST /api/auth/login` returns a signed JWT (HS256, 8 h). Send it as
  `Authorization: Bearer <token>`. The frontend verifies the same token with the shared `AUTH_SECRET`.
- RBAC: `src/lib/rbac.ts` (roles, permissions, role homes); route guards in `src/middleware/auth.ts`.
- Tests: Vitest unit tests + Supertest API tests against a real Postgres (`tests/`).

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
| GET | `/api/dashboard/accounts` | ACCOUNTANT | → `{ students }` |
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

## Workflow

Push to `dev` → GitHub Actions (typecheck, tests on a fresh Postgres, build, smoke test) →
on success CI fast-forwards `main` → Render deploys `main`. Never push to `main` directly.

## Run locally

```bash
cp .env.example .env        # DATABASE_URL, AUTH_SECRET, SEED_DEMO_PASSWORD, CORS_ORIGINS
npm install
npx prisma migrate deploy && npm run db:seed
npm run dev                 # http://localhost:4000
```

Demo accounts (password = `SEED_DEMO_PASSWORD`): `admin`, `headmaster`, `accountant`,
`teacher1` (class teacher of Class 9-A), `teacher2`, `student1`, `student2`, `guardian1`.
