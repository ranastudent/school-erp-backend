// Student attendance. A teacher who teaches in a section (or is its class
// teacher) marks it per day; the class teacher sees the whole section's
// report; students and guardians see their own records.
import { Router } from "express";
import { z } from "zod";
import type { AttendanceStatus } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { currentYear, dateOnly, HttpError, idParam, parse, ymd } from "../lib/http.js";
import { assertCanViewStudent, forbidden, isAdminish, studentOf, teacherOf, teacherSectionLink, todayDhaka } from "../lib/access.js";
import type { SessionPayload } from "../lib/session.js";
import { audit, requireAuth } from "../middleware/auth.js";
import { sectionRoster } from "./academics.js";
import { isHoliday } from "./calendar.js";

export const attendanceRouter = Router();
attendanceRouter.use(requireAuth);

const STATUSES = ["PRESENT", "ABSENT", "LATE", "LEAVE"] as const;

/** mode "mark": teaches or class teacher. mode "report": class teacher only. Admins always. */
async function assertSectionAccess(s: SessionPayload, sectionId: string, mode: "mark" | "report") {
  if (isAdminish(s)) {
    if (!(await prisma.section.findUnique({ where: { id: sectionId } }))) throw new HttpError(404, "section_not_found");
    return;
  }
  if (s.role !== "TEACHER") throw forbidden();
  const link = await teacherSectionLink((await teacherOf(s.uid)).id, sectionId);
  if (link.classTeacher || (mode === "mark" && link.teaches)) return;
  throw forbidden();
}

function range(q: Record<string, unknown>) {
  const r = parse(z.object({ from: dateOnly.optional(), to: dateOnly.optional() }), { from: q.from || undefined, to: q.to || undefined });
  return r;
}

async function yearRange(q: Record<string, unknown>) {
  const y = await currentYear();
  const r = range(q);
  return { from: r.from ?? y.startsOn, to: r.to ?? y.endsOn };
}

function summarize(statuses: AttendanceStatus[]) {
  const c = { PRESENT: 0, ABSENT: 0, LATE: 0, LEAVE: 0 } as Record<AttendanceStatus, number>;
  for (const st of statuses) c[st]++;
  const total = statuses.length;
  const attended = c.PRESENT + c.LATE;
  return {
    present: c.PRESENT,
    absent: c.ABSENT,
    late: c.LATE,
    leave: c.LEAVE,
    total,
    percent: total ? Math.round((attended / total) * 10000) / 100 : null,
  };
}

/** Roster for one day with each student's status (null = not marked yet). */
attendanceRouter.get("/sections/:id", async (req, res) => {
  const sectionId = idParam(req);
  await assertSectionAccess(req.session!, sectionId, "mark");
  const { date } = parse(z.object({ date: dateOnly.optional() }), { date: req.query.date || undefined });
  const day = date ?? todayDhaka();
  const [roster, rows] = await Promise.all([
    sectionRoster(sectionId),
    prisma.attendance.findMany({ where: { sectionId, date: day } }),
  ]);
  const byStudent = new Map(rows.map((r) => [r.studentId, r]));
  res.json({
    date: ymd(day),
    holiday: await isHoliday(day),
    students: roster.map((st) => ({
      ...st,
      status: byStudent.get(st.studentId)?.status ?? null,
      remark: byStudent.get(st.studentId)?.remark ?? null,
    })),
  });
});

const markSchema = z.object({
  date: dateOnly,
  records: z
    .array(
      z.object({
        studentId: z.string().min(1),
        status: z.enum(STATUSES),
        remark: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .min(1)
    .max(300),
});

/** Mark/update a day's attendance for a section (upsert per student). */
attendanceRouter.put("/sections/:id", async (req, res) => {
  const sectionId = idParam(req);
  const s = req.session!;
  await assertSectionAccess(s, sectionId, "mark");
  const { date, records } = parse(markSchema, req.body);
  if (date > todayDhaka()) throw new HttpError(400, "future_date");
  if (await isHoliday(date)) throw new HttpError(409, "holiday");
  const enrolled = new Set((await sectionRoster(sectionId)).map((r) => r.studentId));
  const outsiders = records.filter((r) => !enrolled.has(r.studentId)).map((r) => r.studentId);
  if (outsiders.length) throw new HttpError(400, "student_not_in_section", { studentIds: outsiders });
  if (new Set(records.map((r) => r.studentId)).size !== records.length) throw new HttpError(400, "duplicate_student");

  await prisma.$transaction(
    records.map((r) =>
      prisma.attendance.upsert({
        where: { studentId_date: { studentId: r.studentId, date } },
        update: { status: r.status, remark: r.remark ?? null, sectionId, markedById: s.uid },
        create: { studentId: r.studentId, sectionId, date, status: r.status, remark: r.remark ?? null, markedById: s.uid },
      }),
    ),
  );
  await audit(s.uid, "attendance.mark", "Section", sectionId, { date: ymd(date), count: records.length });
  res.json({ date: ymd(date), saved: records.length });
});

/** Class teacher's (or admin's) whole-section report for a date range. */
attendanceRouter.get("/sections/:id/report", async (req, res) => {
  const sectionId = idParam(req);
  await assertSectionAccess(req.session!, sectionId, "report");
  const { from, to } = await yearRange(req.query);
  const [roster, rows] = await Promise.all([
    sectionRoster(sectionId),
    prisma.attendance.findMany({ where: { sectionId, date: { gte: from, lte: to } }, select: { studentId: true, status: true, date: true } }),
  ]);
  const days = new Set(rows.map((r) => ymd(r.date)));
  res.json({
    from: ymd(from),
    to: ymd(to),
    daysMarked: days.size,
    students: roster.map((st) => ({
      ...st,
      ...summarize(rows.filter((r) => r.studentId === st.studentId).map((r) => r.status)),
    })),
  });
});

export async function studentRecords(studentId: string, q: Record<string, unknown>) {
  const { from, to } = await yearRange(q);
  const rows = await prisma.attendance.findMany({
    where: { studentId, date: { gte: from, lte: to } },
    orderBy: { date: "desc" },
  });
  return {
    studentId,
    from: ymd(from),
    to: ymd(to),
    summary: summarize(rows.map((r) => r.status)),
    records: rows.map((r) => ({ date: ymd(r.date), status: r.status, remark: r.remark })),
  };
}

/** Student: own attendance. */
attendanceRouter.get("/me", async (req, res) => {
  if (req.session!.role !== "STUDENT") throw forbidden();
  const st = await studentOf(req.session!.uid);
  res.json(await studentRecords(st.id, req.query));
});

/** One student's attendance: guardian (own child), class teacher, admins, the student. */
attendanceRouter.get("/students/:id", async (req, res) => {
  const st = await assertCanViewStudent(req.session!, idParam(req));
  res.json(await studentRecords(st.id, req.query));
});
