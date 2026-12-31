# School ERP — Backend API

REST API for the School ERP. The web frontend lives in
[ranastudent/school-erp](https://github.com/ranastudent/school-erp).

- Stack: Node 22 · Express 5 · TypeScript · Prisma 6 · PostgreSQL (Neon)
- Auth: `POST /api/auth/login` returns a signed JWT (HS256, 8 h). Send it as
  `Authorization: Bearer <token>`. The frontend verifies the same token with the shared `AUTH_SECRET`.
- RBAC: `src/lib/rbac.ts` (roles, permissions, role homes); route guards in `src/middleware/auth.ts`.
- Tests: Vitest unit tests + Supertest API tests against a real Postgres (`tests/`).

## Endpoints

| Method | Path | Who |
| --- | --- | --- |
| GET | `/api/health` | public |
| GET | `/api/public/institution` | public |
| POST | `/api/auth/login` | public |
| GET | `/api/auth/me` | signed in |
| GET | `/api/dashboard/{admin,headmaster,teacher,accounts,student,guardian}` | that role only |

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
