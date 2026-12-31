// Leave applications. TEACHER and STUDENT apply for themselves; a GUARDIAN may
// apply for their child. HEADMASTER decides all; a class teacher may decide
// student leaves of their own section. Nobody decides their own.
import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { dateOnly, HttpError, idParam, parse, ymd } from "../lib/http.js";
import { currentEnrollment, forbidden, guardianOf, studentOf, teacherOf } from "../lib/access.js";
import type { SessionPayload } from "../lib/session.js";
import { audit, requireAuth, requireRole } from "../middleware/auth.js";

export const leavesRouter = Router();
leavesRouter.use(requireAuth);

const TYPES = ["SICK", "CASUAL", "FAMILY", "OTHER"] as const;
const STATUSES = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const;

const include = {
  applicant: { select: { name: true, role: true } },
  student: { select: { id: true, studentNo: true, user: { select: { name: true } } } },
  decidedBy: { select: { name: true } },
} satisfies Prisma.LeaveApplicationInclude;
type Row = Prisma.LeaveApplicationGetPayload<{ include: typeof include }>;

const view = (l: Row) => ({
  id: l.id,
  type: l.type,
  fromDate: ymd(l.fromDate),
  toDate: ymd(l.toDate),
  days: l.days,
  reason: l.reason,
  status: l.status,
  applicant: { id: l.applicantId, name: l.applicant.name, role: l.applicantRole },
  student: l.student ? { id: l.student.id, studentNo: l.student.studentNo, name: l.student.user.name } : null,
  sectionId: l.sectionId,
  decidedBy: l.decidedBy?.name ?? null,
  decidedAt: l.decidedAt,
  decisionNote: l.decisionNote,
  createdAt: l.createdAt,
});

leavesRouter.post("/", requireRole("TEACHER", "STUDENT", "GUARDIAN"), async (req, res) => {
  const s = req.session!;
  const d = parse(
    z.object({
      type: z.enum(TYPES).default("OTHER"),
      fromDate: dateOnly,
      toDate: dateOnly,
      reason: z.string().trim().min(3).max(2000),
      studentId: z.string().min(1).optional(),
    }),
    req.body,
  );
  if (d.toDate < d.fromDate) throw new HttpError(400, "invalid_range");
  const days = Math.round((d.toDate.getTime() - d.fromDate.getTime()) / 86_400_000) + 1;
  if (days > 60) throw new HttpError(400, "too_long");

  let studentId: string | null = null;
  if (s.role === "STUDENT") studentId = (await studentOf(s.uid)).id;
  if (s.role === "GUARDIAN") {
    const g = await guardianOf(s.uid);
    if (!d.studentId || !g.children.some((c) => c.id === d.studentId)) throw forbidden();
    studentId = d.studentId;
  }
  if (s.role === "TEACHER") await teacherOf(s.uid);
  const sectionId = studentId ? ((await currentEnrollment(studentId))?.sectionId ?? null) : null;

  const overlap = await prisma.leaveApplication.count({
    where: {
      status: { in: ["PENDING", "APPROVED"] },
      ...(studentId ? { studentId } : { applicantId: s.uid, studentId: null }),
      fromDate: { lte: d.toDate },
      toDate: { gte: d.fromDate },
    },
  });
  if (overlap) throw new HttpError(409, "overlapping_leave");

  const leave = await prisma.leaveApplication.create({
    data: { applicantId: s.uid, applicantRole: s.role, studentId, sectionId, type: d.type, fromDate: d.fromDate, toDate: d.toDate, days, reason: d.reason },
    include,
  });
  await audit(s.uid, "leave.apply", "LeaveApplication", leave.id, { days });
  res.status(201).json({ leave: view(leave) });
});

/** Own applications (guardian: also those for their children). */
leavesRouter.get("/mine", async (req, res) => {
  const s = req.session!;
  const where: Prisma.LeaveApplicationWhereInput =
    s.role === "GUARDIAN"
      ? { OR: [{ applicantId: s.uid }, { studentId: { in: (await guardianOf(s.uid)).children.map((c) => c.id) } }] }
      : s.role === "STUDENT"
        ? { studentId: (await studentOf(s.uid)).id }
        : { applicantId: s.uid };
  const rows = await prisma.leaveApplication.findMany({ where, include, orderBy: { createdAt: "desc" } });
  res.json({ items: rows.map(view) });
});

/** What this user may review: headmaster everything, class teacher their sections' student leaves. */
async function reviewScope(s: SessionPayload): Promise<Prisma.LeaveApplicationWhereInput | null> {
  if (s.role === "HEADMASTER") return {};
  if (s.role === "TEACHER") {
    const t = await prisma.teacher.findUnique({ where: { userId: s.uid }, include: { classTeacherOf: { select: { id: true } } } });
    const ids = t?.classTeacherOf.map((x) => x.id) ?? [];
    return ids.length ? { studentId: { not: null }, sectionId: { in: ids } } : null;
  }
  return null;
}

leavesRouter.get("/", async (req, res) => {
  const scope = await reviewScope(req.session!);
  if (!scope) throw forbidden();
  const q = parse(
    z.object({ status: z.enum(STATUSES).optional(), kind: z.enum(["staff", "student"]).optional() }),
    { status: req.query.status || undefined, kind: req.query.kind || undefined },
  );
  const rows = await prisma.leaveApplication.findMany({
    where: {
      AND: [
        scope,
        q.status ? { status: q.status } : {},
        q.kind === "staff" ? { studentId: null } : q.kind === "student" ? { studentId: { not: null } } : {},
      ],
    },
    include,
    orderBy: { createdAt: "desc" },
  });
  res.json({ items: rows.map(view) });
});

async function decide(req: Request, approve: boolean) {
  const s = req.session!;
  const { note } = parse(z.object({ note: z.string().trim().max(500).optional() }), req.body ?? {});
  const scope = await reviewScope(s);
  if (!scope) throw forbidden();
  const leave = await prisma.leaveApplication.findUnique({ where: { id: idParam(req) } });
  if (!leave) throw new HttpError(404, "not_found");
  if (!(await prisma.leaveApplication.count({ where: { AND: [scope, { id: leave.id }] } }))) throw forbidden();
  if (leave.applicantId === s.uid) throw new HttpError(403, "cannot_decide_own");
  if (leave.status !== "PENDING") throw new HttpError(409, "already_decided");
  const updated = await prisma.leaveApplication.update({
    where: { id: leave.id },
    data: { status: approve ? "APPROVED" : "REJECTED", decidedById: s.uid, decidedAt: new Date(), decisionNote: note ?? null },
    include,
  });
  await audit(s.uid, approve ? "leave.approve" : "leave.reject", "LeaveApplication", leave.id);
  return view(updated);
}

leavesRouter.post("/:id/approve", async (req, res) => res.json({ leave: await decide(req, true) }));
leavesRouter.post("/:id/reject", async (req, res) => res.json({ leave: await decide(req, false) }));

leavesRouter.post("/:id/cancel", async (req, res) => {
  const leave = await prisma.leaveApplication.findUnique({ where: { id: idParam(req) } });
  if (!leave) throw new HttpError(404, "not_found");
  if (leave.applicantId !== req.session!.uid) throw forbidden();
  if (leave.status !== "PENDING") throw new HttpError(409, "already_decided");
  const updated = await prisma.leaveApplication.update({ where: { id: leave.id }, data: { status: "CANCELLED" }, include });
  res.json({ leave: view(updated) });
});
