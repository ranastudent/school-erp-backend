// Exams & results.
// Marks: subject teacher of (section, subject) while DRAFT → class teacher
// verifies → headmaster publishes. Admit card and marksheet for a student are
// LOCKED (403 dues_pending) while that student has any due; computed per
// request, so they unlock by themselves when dues reach zero.
import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { currentYear, dateOnly, HttpError, idParam, institutionId, parse, ymd } from "../lib/http.js";
import { assertCanViewStudent, forbidden, isAdminish, studentOf, teacherOf, teacherSectionLink } from "../lib/access.js";
import { studentDue } from "../lib/fees.js";
import { computeResult } from "../lib/grading.js";
import type { SessionPayload } from "../lib/session.js";
import { audit, requireAuth, requirePermission } from "../middleware/auth.js";

export const examsRouter = Router();
examsRouter.use(requireAuth);

type Exam = NonNullable<Awaited<ReturnType<typeof prisma.exam.findUnique>>>;

export const examView = (e: Exam) => ({
  id: e.id,
  name: e.name,
  academicYearId: e.academicYearId,
  startsOn: ymd(e.startsOn),
  endsOn: ymd(e.endsOn),
  fullMarks: e.fullMarks,
  passMarks: e.passMarks,
  instructions: e.instructions,
});

async function loadExam(id: string) {
  const e = await prisma.exam.findUnique({ where: { id } });
  if (!e) throw new HttpError(404, "exam_not_found");
  return e;
}

async function examSection(examId: string, sectionId: string) {
  if (!(await prisma.section.findUnique({ where: { id: sectionId } }))) throw new HttpError(404, "section_not_found");
  return prisma.examSection.upsert({
    where: { examId_sectionId: { examId, sectionId } },
    update: {},
    create: { examId, sectionId },
  });
}

async function roster(sectionId: string, academicYearId: string) {
  const rows = await prisma.enrollment.findMany({
    where: { sectionId, academicYearId },
    include: { student: { include: { user: { select: { name: true } } } } },
    orderBy: { roll: "asc" },
  });
  return rows.map((e) => ({ studentId: e.studentId, studentNo: e.student.studentNo, name: e.student.user.name, roll: e.roll }));
}

async function sectionSubjects(sectionId: string) {
  return prisma.sectionSubject.findMany({
    where: { sectionId },
    include: { subject: true, teacher: { include: { user: { select: { name: true } } } } },
    orderBy: { subject: { code: "asc" } },
  });
}

/** Admins, or a teacher linked to the section (class teacher or subject teacher). */
async function assertSectionStaff(s: SessionPayload, sectionId: string, classTeacherOnly = false) {
  if (isAdminish(s)) return;
  if (s.role !== "TEACHER") throw forbidden();
  const link = await teacherSectionLink((await teacherOf(s.uid)).id, sectionId);
  if (link.classTeacher || (!classTeacherOnly && link.teaches)) return;
  throw forbidden();
}

// ---- Exams CRUD ----------------------------------------------------------------
examsRouter.get("/", async (req, res) => {
  const year =
    typeof req.query.year === "string" && req.query.year
      ? await prisma.academicYear.findFirst({ where: { institutionId: await institutionId(), name: req.query.year } })
      : await currentYear();
  if (!year) throw new HttpError(404, "academic_year_not_found");
  const exams = await prisma.exam.findMany({ where: { academicYearId: year.id }, orderBy: { startsOn: "asc" } });
  res.json({ exams: exams.map(examView) });
});

const examSchema = z.object({
  name: z.string().trim().min(1).max(100),
  startsOn: dateOnly,
  endsOn: dateOnly,
  fullMarks: z.number().int().min(1).max(1000).default(100),
  passMarks: z.number().int().min(0).max(1000).default(33),
  instructions: z.string().trim().max(5000).nullable().optional(),
  academicYearId: z.string().min(1).optional(),
});

examsRouter.post("/", requirePermission("academics.manage"), async (req, res) => {
  const d = parse(examSchema, req.body);
  if (d.endsOn < d.startsOn) throw new HttpError(400, "invalid_range");
  if (d.passMarks > d.fullMarks) throw new HttpError(400, "pass_marks_exceed_full_marks");
  const exam = await prisma.exam.create({ data: { ...d, academicYearId: d.academicYearId ?? (await currentYear()).id } });
  await audit(req.session!.uid, "exam.create", "Exam", exam.id);
  res.status(201).json({ exam: examView(exam) });
});

examsRouter.get("/:examId", async (req, res) => {
  res.json({ exam: examView(await loadExam(idParam(req, "examId"))) });
});

examsRouter.patch("/:examId", requirePermission("academics.manage"), async (req, res) => {
  const d = parse(examSchema.partial().omit({ academicYearId: true }), req.body);
  const cur = await loadExam(idParam(req, "examId"));
  const merged = { ...cur, ...d };
  if (merged.endsOn < merged.startsOn) throw new HttpError(400, "invalid_range");
  if (merged.passMarks > merged.fullMarks) throw new HttpError(400, "pass_marks_exceed_full_marks");
  if ((d.fullMarks !== undefined || d.passMarks !== undefined) && (await prisma.mark.count({ where: { examId: cur.id } })))
    throw new HttpError(409, "marks_exist");
  const exam = await prisma.exam.update({ where: { id: cur.id }, data: d });
  res.json({ exam: examView(exam) });
});

examsRouter.delete("/:examId", requirePermission("academics.manage"), async (req, res) => {
  const cur = await loadExam(idParam(req, "examId"));
  if (await prisma.mark.count({ where: { examId: cur.id } })) throw new HttpError(409, "marks_exist");
  await prisma.exam.delete({ where: { id: cur.id } });
  res.status(204).end();
});

// ---- Section workflow --------------------------------------------------------------
async function sectionStatus(exam: Exam, sectionId: string) {
  const es = await examSection(exam.id, sectionId);
  const [students, subjects, counts] = await Promise.all([
    roster(sectionId, exam.academicYearId),
    sectionSubjects(sectionId),
    prisma.mark.groupBy({
      by: ["subjectId"],
      where: { examId: exam.id, sectionId, OR: [{ marks: { not: null } }, { absent: true }] },
      _count: true,
    }),
  ]);
  const entered = new Map(counts.map((c) => [c.subjectId, c._count]));
  const subj = subjects.map((ss) => ({
    subjectId: ss.subjectId,
    code: ss.subject.code,
    name: ss.subject.name,
    teacher: ss.teacher ? { id: ss.teacher.id, name: ss.teacher.user.name } : null,
    entered: entered.get(ss.subjectId) ?? 0,
    total: students.length,
  }));
  return {
    examId: exam.id,
    sectionId,
    status: es.status,
    verifiedAt: es.verifiedAt,
    publishedAt: es.publishedAt,
    returnNote: es.returnNote,
    students: students.length,
    complete: subj.length > 0 && subj.every((x) => x.entered >= x.total),
    subjects: subj,
  };
}

examsRouter.get("/:examId/sections/:sectionId", async (req, res) => {
  const sectionId = idParam(req, "sectionId");
  await assertSectionStaff(req.session!, sectionId);
  res.json(await sectionStatus(await loadExam(idParam(req, "examId")), sectionId));
});

/** Marks roster for one subject. Subject teacher, class teacher, admins. */
examsRouter.get("/:examId/sections/:sectionId/subjects/:subjectId/marks", async (req, res) => {
  const exam = await loadExam(idParam(req, "examId"));
  const sectionId = idParam(req, "sectionId");
  const subjectId = idParam(req, "subjectId");
  const s = req.session!;
  if (!isAdminish(s)) {
    if (s.role !== "TEACHER") throw forbidden();
    const t = await teacherOf(s.uid);
    const link = await teacherSectionLink(t.id, sectionId);
    const mine = await prisma.sectionSubject.count({ where: { sectionId, subjectId, teacherId: t.id } });
    if (!link.classTeacher && !mine) throw forbidden();
  }
  const es = await examSection(exam.id, sectionId);
  const [students, marks] = await Promise.all([
    roster(sectionId, exam.academicYearId),
    prisma.mark.findMany({ where: { examId: exam.id, sectionId, subjectId } }),
  ]);
  const by = new Map(marks.map((m) => [m.studentId, m]));
  res.json({
    exam: examView(exam),
    status: es.status,
    editable: es.status === "DRAFT",
    students: students.map((st) => ({ ...st, marks: by.get(st.studentId)?.marks ?? null, absent: by.get(st.studentId)?.absent ?? false })),
  });
});

/** Enter/update marks. Only the subject teacher assigned to this section+subject, only while DRAFT. */
examsRouter.put("/:examId/sections/:sectionId/subjects/:subjectId/marks", requirePermission("marks.enter_own_subject"), async (req, res) => {
  const exam = await loadExam(idParam(req, "examId"));
  const sectionId = idParam(req, "sectionId");
  const subjectId = idParam(req, "subjectId");
  const t = await teacherOf(req.session!.uid);
  const assigned = await prisma.sectionSubject.count({ where: { sectionId, subjectId, teacherId: t.id } });
  if (!assigned) throw forbidden();
  const { marks } = parse(
    z.object({
      marks: z
        .array(
          z.object({
            studentId: z.string().min(1),
            marks: z.number().int().min(0).nullable().optional(),
            absent: z.boolean().default(false),
          }),
        )
        .min(1)
        .max(300),
    }),
    req.body,
  );
  const es = await examSection(exam.id, sectionId);
  if (es.status !== "DRAFT") throw new HttpError(409, "marks_locked", { status: es.status });
  const over = marks.filter((m) => (m.marks ?? 0) > exam.fullMarks).map((m) => m.studentId);
  if (over.length) throw new HttpError(400, "marks_exceed_full_marks", { studentIds: over, fullMarks: exam.fullMarks });
  const enrolled = new Set((await roster(sectionId, exam.academicYearId)).map((r) => r.studentId));
  const outsiders = marks.filter((m) => !enrolled.has(m.studentId)).map((m) => m.studentId);
  if (outsiders.length) throw new HttpError(400, "student_not_in_section", { studentIds: outsiders });

  const before = await prisma.mark.findMany({ where: { examId: exam.id, subjectId, studentId: { in: marks.map((m) => m.studentId) } } });
  await prisma.$transaction(
    marks.map((m) => {
      const value = m.absent ? null : (m.marks ?? null);
      return prisma.mark.upsert({
        where: { examId_studentId_subjectId: { examId: exam.id, studentId: m.studentId, subjectId } },
        update: { marks: value, absent: m.absent, enteredById: req.session!.uid, sectionId },
        create: { examId: exam.id, studentId: m.studentId, subjectId, sectionId, marks: value, absent: m.absent, enteredById: req.session!.uid },
      });
    }),
  );
  const prev = new Map(before.map((b) => [b.studentId, { marks: b.marks, absent: b.absent }]));
  await audit(req.session!.uid, "marks.update", "Exam", exam.id, {
    sectionId,
    subjectId,
    changes: marks.map((m) => ({ studentId: m.studentId, from: prev.get(m.studentId) ?? null, to: { marks: m.absent ? null : (m.marks ?? null), absent: m.absent } })),
  });
  res.json({ saved: marks.length });
});

async function transition(req: Request, opts: { from: string[]; to: "DRAFT" | "VERIFIED" | "PUBLISHED"; action: string; note?: string }) {
  const exam = await loadExam(idParam(req, "examId"));
  const sectionId = idParam(req, "sectionId");
  const es = await examSection(exam.id, sectionId);
  if (!opts.from.includes(es.status)) throw new HttpError(409, "invalid_status", { status: es.status });
  const uid = req.session!.uid;
  const now = new Date();
  const data =
    opts.to === "VERIFIED"
      ? { status: opts.to, verifiedById: uid, verifiedAt: now, returnNote: null, ...(es.status === "PUBLISHED" ? { publishedAt: null, publishedById: null } : {}) }
      : opts.to === "PUBLISHED"
        ? { status: opts.to, publishedById: uid, publishedAt: now }
        : { status: opts.to, verifiedAt: null, verifiedById: null, publishedAt: null, publishedById: null, returnNote: opts.note ?? null };
  await prisma.examSection.update({ where: { id: es.id }, data });
  await audit(uid, opts.action, "ExamSection", es.id, { examId: exam.id, sectionId, from: es.status, to: opts.to, note: opts.note });
  return sectionStatus(exam, sectionId);
}

/** Class teacher verifies a complete section. */
examsRouter.post("/:examId/sections/:sectionId/verify", async (req, res) => {
  const sectionId = idParam(req, "sectionId");
  const s = req.session!;
  if (s.role !== "TEACHER") throw forbidden();
  if (!(await teacherSectionLink((await teacherOf(s.uid)).id, sectionId)).classTeacher) throw forbidden();
  const st = await sectionStatus(await loadExam(idParam(req, "examId")), sectionId);
  if (!st.complete) {
    throw new HttpError(409, "marks_incomplete", {
      missing: st.subjects.filter((x) => x.entered < x.total).map((x) => ({ subjectId: x.subjectId, code: x.code, missing: x.total - x.entered })),
    });
  }
  res.json(await transition(req, { from: ["DRAFT"], to: "VERIFIED", action: "results.verify" }));
});

/** Class teacher takes back a verification (before publish) to allow corrections. */
examsRouter.post("/:examId/sections/:sectionId/unverify", async (req, res) => {
  const sectionId = idParam(req, "sectionId");
  const s = req.session!;
  if (s.role !== "TEACHER" || !(await teacherSectionLink((await teacherOf(s.uid)).id, sectionId)).classTeacher) throw forbidden();
  res.json(await transition(req, { from: ["VERIFIED"], to: "DRAFT", action: "results.unverify" }));
});

examsRouter.post("/:examId/sections/:sectionId/publish", requirePermission("results.publish"), async (req, res) => {
  res.json(await transition(req, { from: ["VERIFIED"], to: "PUBLISHED", action: "results.publish" }));
});

/** Headmaster sends a verified/published section back to DRAFT for corrections. */
examsRouter.post("/:examId/sections/:sectionId/return", requirePermission("results.publish"), async (req, res) => {
  const { note } = parse(z.object({ note: z.string().trim().min(1).max(500) }), req.body ?? {});
  res.json(await transition(req, { from: ["VERIFIED", "PUBLISHED"], to: "DRAFT", action: "results.return", note }));
});

// ---- Results -------------------------------------------------------------------------
export async function tabulate(exam: Exam, sectionId: string) {
  const [students, subjects, marks] = await Promise.all([
    roster(sectionId, exam.academicYearId),
    sectionSubjects(sectionId),
    prisma.mark.findMany({ where: { examId: exam.id, sectionId } }),
  ]);
  const key = (st: string, su: string) => `${st}:${su}`;
  const m = new Map(marks.map((x) => [key(x.studentId, x.subjectId), x]));
  const rows = students.map((st) => {
    const r = computeResult(
      subjects.map((ss) => {
        const x = m.get(key(st.studentId, ss.subjectId));
        return { marks: x?.marks ?? null, absent: x?.absent ?? false };
      }),
      exam.fullMarks,
      exam.passMarks,
    );
    return {
      ...st,
      subjects: subjects.map((ss, i) => ({
        subjectId: ss.subjectId,
        code: ss.subject.code,
        name: ss.subject.name,
        marks: r.subjects[i].marks,
        absent: r.subjects[i].absent,
        grade: r.subjects[i].grade,
        point: r.subjects[i].point,
      })),
      totalMarks: r.totalMarks,
      fullTotal: r.fullTotal,
      gpa: r.gpa,
      grade: r.grade,
      passed: r.passed,
      position: 0,
    };
  });
  // Merit: passed first, then GPA, then total marks.
  const ranked = [...rows].sort(
    (a, b) => Number(b.passed) - Number(a.passed) || b.gpa - a.gpa || b.totalMarks - a.totalMarks,
  );
  ranked.forEach((r, i) => {
    const prev = ranked[i - 1];
    r.position = prev && prev.passed === r.passed && prev.gpa === r.gpa && prev.totalMarks === r.totalMarks ? prev.position : i + 1;
  });
  return rows;
}

/** Tabulation sheet for a section: class teacher and admins, any status. */
examsRouter.get("/:examId/sections/:sectionId/results", async (req, res) => {
  const sectionId = idParam(req, "sectionId");
  await assertSectionStaff(req.session!, sectionId, true);
  const exam = await loadExam(idParam(req, "examId"));
  const es = await examSection(exam.id, sectionId);
  const rows = await tabulate(exam, sectionId);
  res.json({
    exam: examView(exam),
    status: es.status,
    summary: {
      students: rows.length,
      passed: rows.filter((r) => r.passed).length,
      gpa5: rows.filter((r) => r.gpa === 5).length,
    },
    students: rows,
  });
});

// ---- Per-student documents (dues-locked) ------------------------------------------------
async function resolveStudent(req: Request) {
  const s = req.session!;
  const raw = idParam(req, "studentId");
  const id = raw === "me" ? (s.role === "STUDENT" ? (await studentOf(s.uid)).id : null) : raw;
  if (!id) throw forbidden();
  return assertCanViewStudent(s, id);
}

/** 403 dues_pending while the student owes anything. Checked on every request. */
export async function assertNoDues(studentId: string) {
  const { due } = await studentDue(studentId);
  if (due > 0) throw new HttpError(403, "dues_pending", { due });
}

export async function studentInExam(exam: Exam, studentId: string) {
  const e = await prisma.enrollment.findUnique({
    where: { studentId_academicYearId: { studentId, academicYearId: exam.academicYearId } },
    include: { section: { include: { schoolClass: true } }, academicYear: true, student: { include: { user: { select: { name: true } } } } },
  });
  if (!e) throw new HttpError(404, "not_enrolled_for_exam");
  return e;
}

const institutionHeader = () =>
  prisma.institution.findFirst({ select: { name: true, nameBn: true, eiin: true, address: true, logoUrl: true }, orderBy: { createdAt: "asc" } });

examsRouter.get("/:examId/admit-card/:studentId", async (req, res) => {
  const exam = await loadExam(idParam(req, "examId"));
  const st = await resolveStudent(req);
  await assertNoDues(st.id);
  const e = await studentInExam(exam, st.id);
  const subjects = await sectionSubjects(e.sectionId);
  res.json({
    admitCard: {
      institution: await institutionHeader(),
      exam: examView(exam),
      student: {
        id: st.id,
        studentNo: st.studentNo,
        name: e.student.user.name,
        className: e.section.schoolClass.name,
        section: e.section.name,
        roll: e.roll,
        academicYear: e.academicYear.name,
      },
      subjects: subjects.map((ss) => ({ code: ss.subject.code, name: ss.subject.name })),
      issuedAt: new Date(),
    },
  });
});

examsRouter.get("/:examId/marksheet/:studentId", async (req, res) => {
  const exam = await loadExam(idParam(req, "examId"));
  const st = await resolveStudent(req);
  await assertNoDues(st.id);
  const e = await studentInExam(exam, st.id);
  const es = await prisma.examSection.findUnique({ where: { examId_sectionId: { examId: exam.id, sectionId: e.sectionId } } });
  if (es?.status !== "PUBLISHED") throw new HttpError(404, "result_not_published");
  const rows = await tabulate(exam, e.sectionId);
  const me = rows.find((r) => r.studentId === st.id)!;
  res.json({
    marksheet: {
      institution: await institutionHeader(),
      exam: examView(exam),
      student: {
        id: st.id,
        studentNo: st.studentNo,
        name: me.name,
        className: e.section.schoolClass.name,
        section: e.section.name,
        roll: e.roll,
        academicYear: e.academicYear.name,
      },
      subjects: me.subjects,
      totalMarks: me.totalMarks,
      fullTotal: me.fullTotal,
      gpa: me.gpa,
      grade: me.grade,
      passed: me.passed,
      position: me.position,
      sectionSize: rows.length,
      publishedAt: es.publishedAt,
    },
  });
});

/** Exams for a student with availability flags, so the UI can show lock state. */
export async function examOverview(studentId: string) {
  const { due } = await studentDue(studentId);
  const year = await currentYear();
  const e = await prisma.enrollment.findUnique({ where: { studentId_academicYearId: { studentId, academicYearId: year.id } } });
  const exams = await prisma.exam.findMany({ where: { academicYearId: year.id }, orderBy: { startsOn: "asc" } });
  const statuses = e
    ? await prisma.examSection.findMany({ where: { sectionId: e.sectionId, examId: { in: exams.map((x) => x.id) } } })
    : [];
  const by = new Map(statuses.map((x) => [x.examId, x.status]));
  return {
    studentId,
    due,
    locked: due > 0,
    exams: exams.map((x) => ({
      ...examView(x),
      resultPublished: by.get(x.id) === "PUBLISHED",
      admitCardAvailable: due === 0 && !!e,
      marksheetAvailable: due === 0 && by.get(x.id) === "PUBLISHED",
    })),
  };
}

examsRouter.get("/students/:studentId/overview", async (req, res) => {
  const st = await resolveStudent(req);
  res.json(await examOverview(st.id));
});
