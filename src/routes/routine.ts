// Class routine: weekly periods per section; each teacher's own timetable.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { HttpError, idParam, institutionId, parse } from "../lib/http.js";
import { currentEnrollment, forbidden, guardianOf, studentOf, teacherOf } from "../lib/access.js";
import { audit, requireAuth, requirePermission } from "../middleware/auth.js";

export const routineRouter = Router();
routineRouter.use(requireAuth);

const slotInclude = {
  subject: { select: { id: true, code: true, name: true } },
  teacher: { select: { id: true, user: { select: { name: true } } } },
  section: { select: { id: true, name: true, schoolClass: { select: { name: true } } } },
} as const;

type SlotRow = Awaited<ReturnType<typeof loadSlots>>[number];
const loadSlots = (where: object) =>
  prisma.routineSlot.findMany({ where, include: slotInclude, orderBy: [{ dayOfWeek: "asc" }, { periodNo: "asc" }] });

const view = (s: SlotRow) => ({
  id: s.id,
  dayOfWeek: s.dayOfWeek,
  periodNo: s.periodNo,
  startTime: s.startTime,
  endTime: s.endTime,
  room: s.room,
  subject: s.subject,
  teacher: s.teacher ? { id: s.teacher.id, name: s.teacher.user.name } : null,
  section: { id: s.section.id, name: s.section.name, className: s.section.schoolClass.name },
});

export async function sectionRoutine(sectionId: string) {
  const section = await prisma.section.findUnique({ where: { id: sectionId }, include: { schoolClass: true } });
  if (!section) throw new HttpError(404, "section_not_found");
  return {
    section: { id: section.id, name: section.name, className: section.schoolClass.name, room: section.room },
    slots: (await loadSlots({ sectionId })).map(view),
  };
}

/** Section routine. Staff: any section. Student: own. Guardian: a child's. */
routineRouter.get("/sections/:id", async (req, res) => {
  const sectionId = idParam(req);
  const s = req.session!;
  if (s.role === "STUDENT") {
    const e = await currentEnrollment((await studentOf(s.uid)).id);
    if (e?.sectionId !== sectionId) throw forbidden();
  } else if (s.role === "GUARDIAN") {
    const g = await guardianOf(s.uid);
    const sections = await Promise.all(g.children.map((c) => currentEnrollment(c.id)));
    if (!sections.some((e) => e?.sectionId === sectionId)) throw forbidden();
  }
  res.json(await sectionRoutine(sectionId));
});

/** "My routine": teacher's timetable, student's section, guardian's children. */
routineRouter.get("/me", async (req, res) => {
  const s = req.session!;
  if (s.role === "TEACHER") {
    const t = await teacherOf(s.uid);
    return res.json({ slots: (await loadSlots({ teacherId: t.id })).map(view) });
  }
  if (s.role === "STUDENT") {
    const e = await currentEnrollment((await studentOf(s.uid)).id);
    if (!e) return res.json({ section: null, slots: [] });
    return res.json(await sectionRoutine(e.sectionId));
  }
  if (s.role === "GUARDIAN") {
    const g = await guardianOf(s.uid);
    const children = [];
    for (const c of g.children) {
      const e = await currentEnrollment(c.id);
      children.push({ studentId: c.id, ...(e ? await sectionRoutine(e.sectionId) : { section: null, slots: [] }) });
    }
    return res.json({ children });
  }
  throw forbidden();
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "expected HH:MM");
const slotSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    periodNo: z.number().int().min(1).max(20),
    startTime: hhmm,
    endTime: hhmm,
    subjectId: z.string().min(1).nullable().optional(),
    teacherId: z.string().min(1).nullable().optional(),
    room: z.string().trim().max(40).nullable().optional(),
  })
  .refine((x) => x.startTime < x.endTime, "startTime must be before endTime");

const overlaps = (a: { startTime: string; endTime: string }, b: { startTime: string; endTime: string }) =>
  a.startTime < b.endTime && b.startTime < a.endTime;

/** Replace a section's whole weekly routine. Rejects teacher double-booking. */
routineRouter.put("/sections/:id", requirePermission("academics.manage"), async (req, res) => {
  const sectionId = idParam(req);
  const { slots } = parse(z.object({ slots: z.array(slotSchema).max(100) }), req.body);
  const section = await prisma.section.findFirst({
    where: { id: sectionId, schoolClass: { institutionId: await institutionId() } },
  });
  if (!section) throw new HttpError(404, "section_not_found");

  const keys = new Set(slots.map((x) => `${x.dayOfWeek}:${x.periodNo}`));
  if (keys.size !== slots.length) throw new HttpError(400, "duplicate_period");
  for (let i = 0; i < slots.length; i++)
    for (let j = i + 1; j < slots.length; j++)
      if (slots[i].dayOfWeek === slots[j].dayOfWeek && overlaps(slots[i], slots[j]))
        throw new HttpError(400, "overlapping_periods");

  const teacherIds = [...new Set(slots.map((x) => x.teacherId).filter((x): x is string => !!x))];
  const subjectIds = [...new Set(slots.map((x) => x.subjectId).filter((x): x is string => !!x))];
  if ((await prisma.teacher.count({ where: { id: { in: teacherIds } } })) !== teacherIds.length)
    throw new HttpError(400, "invalid_teacher");
  if ((await prisma.subject.count({ where: { id: { in: subjectIds } } })) !== subjectIds.length)
    throw new HttpError(400, "invalid_subject");

  // Same teacher, same day, overlapping time, another section → conflict.
  const others = await prisma.routineSlot.findMany({
    where: { teacherId: { in: teacherIds }, sectionId: { not: sectionId } },
    include: { section: { include: { schoolClass: true } } },
  });
  const conflicts = slots.flatMap((x) =>
    others
      .filter((o) => o.teacherId === x.teacherId && o.dayOfWeek === x.dayOfWeek && overlaps(o, x))
      .map((o) => ({
        teacherId: o.teacherId,
        dayOfWeek: o.dayOfWeek,
        periodNo: x.periodNo,
        busyIn: `${o.section.schoolClass.name}-${o.section.name}`,
        busyTime: `${o.startTime}-${o.endTime}`,
      })),
  );
  if (conflicts.length) throw new HttpError(409, "teacher_conflict", { conflicts });

  await prisma.$transaction([
    prisma.routineSlot.deleteMany({ where: { sectionId } }),
    prisma.routineSlot.createMany({
      data: slots.map((x) => ({ ...x, sectionId, subjectId: x.subjectId ?? null, teacherId: x.teacherId ?? null })),
    }),
  ]);
  await audit(req.session!.uid, "routine.replace", "Section", sectionId, { slots: slots.length });
  res.json(await sectionRoutine(sectionId));
});
