// Academic structure: years, classes, sections, subjects, teacher assignments,
// section rosters. Reads for staff; writes need `academics.manage`.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { currentYear, dateOnly, HttpError, idParam, institutionId, parse } from "../lib/http.js";
import { forbidden, isAdminish, teacherOf, teacherSectionLink } from "../lib/access.js";
import { audit, requireAuth, requirePermission, requireRole } from "../middleware/auth.js";

export const academicsRouter = Router();
academicsRouter.use(requireAuth);

const manage = requirePermission("academics.manage");
const staff = requireRole("SUPER_ADMIN", "HEADMASTER", "TEACHER", "ACCOUNTANT");

academicsRouter.get("/years", async (_req, res) => {
  const years = await prisma.academicYear.findMany({
    where: { institutionId: await institutionId() },
    orderBy: { startsOn: "desc" },
    omit: { institutionId: true },
  });
  res.json({ years });
});

academicsRouter.post("/years", manage, async (req, res) => {
  const d = parse(
    z.object({ name: z.string().trim().min(1).max(20), startsOn: dateOnly, endsOn: dateOnly, isCurrent: z.boolean().default(false) }),
    req.body,
  );
  if (d.endsOn <= d.startsOn) throw new HttpError(400, "invalid_range");
  const iid = await institutionId();
  const year = await prisma.$transaction(async (tx) => {
    if (d.isCurrent) await tx.academicYear.updateMany({ where: { institutionId: iid }, data: { isCurrent: false } });
    return tx.academicYear.create({ data: { ...d, institutionId: iid } });
  });
  res.status(201).json({ year });
});

academicsRouter.get("/classes", staff, async (_req, res) => {
  const classes = await prisma.schoolClass.findMany({
    where: { institutionId: await institutionId() },
    orderBy: { level: "asc" },
    include: {
      sections: {
        orderBy: { name: "asc" },
        include: { classTeacher: { select: { id: true, user: { select: { name: true } } } } },
      },
    },
  });
  res.json({
    classes: classes.map((c) => ({
      id: c.id,
      name: c.name,
      level: c.level,
      sections: c.sections.map((s) => ({
        id: s.id,
        name: s.name,
        room: s.room,
        classTeacher: s.classTeacher ? { id: s.classTeacher.id, name: s.classTeacher.user.name } : null,
      })),
    })),
  });
});

academicsRouter.post("/classes", manage, async (req, res) => {
  const d = parse(z.object({ name: z.string().trim().min(1).max(60), level: z.number().int().min(0).max(30) }), req.body);
  const c = await prisma.schoolClass.create({ data: { ...d, institutionId: await institutionId() } });
  res.status(201).json({ class: c });
});

const teacherIdField = z.string().min(1).nullable().optional();

async function assertTeacher(teacherId: string | null | undefined) {
  if (!teacherId) return;
  const t = await prisma.teacher.findFirst({ where: { id: teacherId, user: { institutionId: await institutionId() } } });
  if (!t) throw new HttpError(400, "invalid_teacher");
}

academicsRouter.post("/classes/:id/sections", manage, async (req, res) => {
  const d = parse(
    z.object({ name: z.string().trim().min(1).max(20), room: z.string().trim().max(40).optional(), classTeacherId: teacherIdField }),
    req.body,
  );
  const c = await prisma.schoolClass.findFirst({ where: { id: idParam(req), institutionId: await institutionId() } });
  if (!c) throw new HttpError(404, "not_found");
  await assertTeacher(d.classTeacherId);
  const section = await prisma.section.create({ data: { ...d, classId: c.id } });
  res.status(201).json({ section });
});

academicsRouter.patch("/sections/:id", manage, async (req, res) => {
  const d = parse(
    z.object({ name: z.string().trim().min(1).max(20).optional(), room: z.string().trim().max(40).nullable().optional(), classTeacherId: teacherIdField }),
    req.body,
  );
  await assertTeacher(d.classTeacherId);
  const section = await prisma.section.update({ where: { id: idParam(req) }, data: d });
  await audit(req.session!.uid, "academics.section.update", "Section", section.id, d);
  res.json({ section });
});

academicsRouter.get("/subjects", async (_req, res) => {
  const subjects = await prisma.subject.findMany({
    where: { institutionId: await institutionId() },
    orderBy: { code: "asc" },
    omit: { institutionId: true },
  });
  res.json({ subjects });
});

academicsRouter.post("/subjects", manage, async (req, res) => {
  const d = parse(
    z.object({ name: z.string().trim().min(1).max(100), code: z.string().trim().min(1).max(20).toUpperCase() }),
    req.body,
  );
  const subject = await prisma.subject.create({ data: { ...d, institutionId: await institutionId() } });
  res.status(201).json({ subject });
});

academicsRouter.get("/teachers", staff, async (_req, res) => {
  const teachers = await prisma.teacher.findMany({
    where: { user: { institutionId: await institutionId(), isActive: true } },
    include: { user: { select: { name: true } } },
    orderBy: { joinedOn: "asc" },
  });
  res.json({ teachers: teachers.map((t) => ({ id: t.id, name: t.user.name, designation: t.designation })) });
});

/** Section detail with subject→teacher assignments. */
academicsRouter.get("/sections/:id", staff, async (req, res) => {
  const s = await prisma.section.findUnique({
    where: { id: idParam(req) },
    include: {
      schoolClass: true,
      classTeacher: { select: { id: true, user: { select: { name: true } } } },
      subjects: {
        include: { subject: true, teacher: { select: { id: true, user: { select: { name: true } } } } },
        orderBy: { subject: { code: "asc" } },
      },
    },
  });
  if (!s) throw new HttpError(404, "not_found");
  res.json({
    section: {
      id: s.id,
      name: s.name,
      room: s.room,
      class: { id: s.schoolClass.id, name: s.schoolClass.name, level: s.schoolClass.level },
      classTeacher: s.classTeacher ? { id: s.classTeacher.id, name: s.classTeacher.user.name } : null,
      subjects: s.subjects.map((ss) => ({
        subjectId: ss.subjectId,
        code: ss.subject.code,
        name: ss.subject.name,
        teacher: ss.teacher ? { id: ss.teacher.id, name: ss.teacher.user.name } : null,
      })),
    },
  });
});

/** Replace the subject→teacher assignments of a section. */
academicsRouter.put("/sections/:id/subjects", manage, async (req, res) => {
  const d = parse(
    z.object({
      subjects: z
        .array(z.object({ subjectId: z.string().min(1), teacherId: z.string().min(1).nullable().optional() }))
        .max(50),
    }),
    req.body,
  );
  const sectionId = idParam(req);
  if (new Set(d.subjects.map((x) => x.subjectId)).size !== d.subjects.length) {
    throw new HttpError(400, "duplicate_subject");
  }
  for (const x of d.subjects) await assertTeacher(x.teacherId);
  await prisma.$transaction(async (tx) => {
    await tx.sectionSubject.deleteMany({
      where: { sectionId, subjectId: { notIn: d.subjects.map((x) => x.subjectId) } },
    });
    for (const x of d.subjects) {
      await tx.sectionSubject.upsert({
        where: { sectionId_subjectId: { sectionId, subjectId: x.subjectId } },
        update: { teacherId: x.teacherId ?? null },
        create: { sectionId, subjectId: x.subjectId, teacherId: x.teacherId ?? null },
      });
    }
  });
  await audit(req.session!.uid, "academics.section.subjects", "Section", sectionId);
  res.json({ ok: true });
});

/** Current-year roster. Teachers only for sections they teach or class-teach. */
academicsRouter.get("/sections/:id/students", staff, async (req, res) => {
  const sectionId = idParam(req);
  const s = req.session!;
  if (s.role === "TEACHER") {
    const link = await teacherSectionLink((await teacherOf(s.uid)).id, sectionId);
    if (!link.teaches && !link.classTeacher) throw forbidden();
  } else if (!isAdminish(s) && s.role !== "ACCOUNTANT") throw forbidden();
  res.json({ students: await sectionRoster(sectionId) });
});

export async function sectionRoster(sectionId: string) {
  const year = await currentYear();
  const rows = await prisma.enrollment.findMany({
    where: { sectionId, academicYearId: year.id },
    include: { student: { include: { user: { select: { name: true } } } } },
    orderBy: { roll: "asc" },
  });
  return rows.map((e) => ({ studentId: e.studentId, studentNo: e.student.studentNo, name: e.student.user.name, roll: e.roll }));
}
