// One summary endpoint per role. Each is guarded by role on the server.
import { Router } from "express";
import { prisma } from "../lib/db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { accountsSummary } from "./fees.js";

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

dashboardRouter.get("/admin", requireRole("SUPER_ADMIN"), async (_req, res) => {
  const [byRole, classes, sections, subjects] = await Promise.all([
    prisma.user.groupBy({ by: ["role"], _count: true }),
    prisma.schoolClass.count(),
    prisma.section.count(),
    prisma.subject.count(),
  ]);
  res.json({
    classes,
    sections,
    subjects,
    usersByRole: byRole.map((r) => ({ role: r.role, count: r._count })),
  });
});

dashboardRouter.get("/headmaster", requireRole("HEADMASTER"), async (_req, res) => {
  const [students, sections, teachers] = await Promise.all([
    prisma.student.count(),
    prisma.section.count(),
    prisma.teacher.findMany({
      include: { user: { select: { name: true } }, classTeacherOf: { include: { schoolClass: true } } },
      orderBy: { joinedOn: "asc" },
    }),
  ]);
  res.json({
    students,
    sections,
    teachers: teachers.map((t) => ({
      id: t.id,
      name: t.user.name,
      designation: t.designation,
      qualification: t.qualification,
      classTeacherOf: t.classTeacherOf.map((s) => `${s.schoolClass.name}-${s.name}`),
    })),
  });
});

dashboardRouter.get("/teacher", requireRole("TEACHER"), async (req, res) => {
  const t = await prisma.teacher.findUnique({
    where: { userId: req.session!.uid },
    include: {
      subjects: { include: { subject: true, section: { include: { schoolClass: true } } } },
      classTeacherOf: { include: { schoolClass: true, _count: { select: { enrollments: true } } } },
    },
  });
  if (!t) return res.status(404).json({ error: "teacher_profile_missing" });
  res.json({
    designation: t.designation,
    qualification: t.qualification,
    subjects: t.subjects.map((ss) => ({
      id: ss.id,
      subject: ss.subject.name,
      className: ss.section.schoolClass.name,
      section: ss.section.name,
    })),
    classTeacherOf: t.classTeacherOf.map((s) => ({
      id: s.id,
      className: s.schoolClass.name,
      section: s.name,
      students: s._count.enrollments,
    })),
  });
});

dashboardRouter.get("/accounts", requireRole("ACCOUNTANT"), async (_req, res) => {
  res.json({ students: await prisma.student.count(), ...(await accountsSummary()) });
});

const enrollmentView = {
  include: { academicYear: true, section: { include: { schoolClass: true } } },
  orderBy: { academicYear: { startsOn: "desc" as const } },
  take: 1,
};

dashboardRouter.get("/student", requireRole("STUDENT"), async (req, res) => {
  const s = await prisma.student.findUnique({
    where: { userId: req.session!.uid },
    include: { guardian: { include: { user: { select: { name: true } } } }, enrollments: enrollmentView },
  });
  if (!s) return res.status(404).json({ error: "student_profile_missing" });
  const e = s.enrollments[0];
  res.json({
    studentNo: s.studentNo,
    className: e?.section.schoolClass.name ?? null,
    section: e?.section.name ?? null,
    roll: e?.roll ?? null,
    academicYear: e?.academicYear.name ?? null,
    guardian: s.guardian?.user.name ?? null,
  });
});

dashboardRouter.get("/guardian", requireRole("GUARDIAN"), async (req, res) => {
  const g = await prisma.guardian.findUnique({
    where: { userId: req.session!.uid },
    include: { children: { include: { user: { select: { name: true } }, enrollments: enrollmentView } } },
  });
  if (!g) return res.status(404).json({ error: "guardian_profile_missing" });
  res.json({
    children: g.children.map((c) => ({
      id: c.id,
      name: c.user.name,
      className: c.enrollments[0]?.section.schoolClass.name ?? null,
      section: c.enrollments[0]?.section.name ?? null,
      roll: c.enrollments[0]?.roll ?? null,
    })),
  });
});
