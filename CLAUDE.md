# CLAUDE.md — backend working rules

This repo is the API. The UI is in [`ranastudent/school-erp-frontend`](https://github.com/ranastudent/school-erp-frontend) (Next.js). A feature usually needs both:
add/extend the endpoint here first (with tests), ship it, then build the UI there.

## Branches and delivery
- Commit and push ONLY to `dev`. CI promotes a passing commit to `main`; Render (`school-erp-backend`) auto-deploys `main`.
- Never push to `main` yourself, never force-push.
- Done = tests pass locally, CI green, `main` at the commit, live `/api/health` shows that commit in `version`.

## Conventions
- Every non-public route: `requireAuth` + `requireRole(...)`/`requirePermission(...)`. Never trust IDs from the client:
  students/guardians read only their own (children's) records via `req.session.uid`; teachers only their assigned sections/subjects.
- Validate request bodies with `zod`; return JSON errors `{ error: "<code>" }` with proper status (400/401/403/404).
- Money is integer taka. Dues are computed (invoices − payments − approved waivers), never stored.
- Admit card / result endpoints must check dues on the server.
- `audit()` for logins, marks changes, result publish, payments, waivers.
- Schema change: edit `prisma/schema.prisma`, `npx prisma migrate dev --name <change>`, commit the migration.
  Render runs `prisma migrate deploy` + the idempotent seed on every deploy.
- Every endpoint gets a Supertest test in `tests/` (happy path + forbidden role + no token).
- ESM: relative imports end in `.js`.

## Environment
`DATABASE_URL`, `AUTH_SECRET` (same value as the frontend), `SEED_DEMO_PASSWORD`, `CORS_ORIGINS`, `PORT`. See `.env.example`.

## Commits
- Commits are authored as the repository owner. Do not add `Co-Authored-By`, `Claude-Session`, "Generated with Claude Code"
  or any other AI attribution line to commit messages or pull request descriptions.
