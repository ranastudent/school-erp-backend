// Guardian portal: everything about the signed-in guardian's own children.
// A child id that is not theirs is 403 — never trust the id in the URL.
import { Router, type Request } from "express";
import { prisma } from "../lib/db.js";
import { HttpError, idParam } from "../lib/http.js";
import { currentEnrollment, forbidden, guardianOf } from "../lib/access.js";
import { studentDue } from "../lib/fees.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { studentRecords } from "./attendance.js";
import { examOverview } from "./exams.js";
import { statement } from "./fees.js";
import { sectionRoutine } from "./routine.js";

export const guardianRouter = Router();
guardianRouter.use(requireAuth, requireRole("GUARDIAN"));

async function child(req: Request) {
  const g = await guardianOf(req.session!.uid);
  const id = idParam(req);
  if (!g.children.some((c) => c.id === id)) {
    if (!(await prisma.student.findUnique({ where: { id } }))) throw new HttpError(404, "student_not_found");
    throw forbidden();
  }
  return id;
}

async function profile(studentId: string) {
  const st = await prisma.student.findUniqueOrThrow({ where: { id: studentId }, include: { user: { select: { name: true, phone: true } } } });
  const e = await currentEnrollment(studentId);
  const classTeacher = e?.section.classTeacherId
    ? await prisma.teacher.findUnique({ where: { id: e.section.classTeacherId }, include: { user: { select: { name: true, phone: true } } } })
    : null;
  const [{ due }, att] = await Promise.all([studentDue(studentId), studentRecords(studentId, {})]);
  return {
    id: st.id,
    name: st.user.name,
    studentNo: st.studentNo,
    dob: st.dob,
    gender: st.gender,
    className: e?.section.schoolClass.name ?? null,
    section: e?.section.name ?? null,
    sectionId: e?.sectionId ?? null,
    roll: e?.roll ?? null,
    academicYear: e?.academicYear.name ?? null,
    classTeacher: classTeacher ? { name: classTeacher.user.name, phone: classTeacher.user.phone } : null,
    due,
    attendance: att.summary,
  };
}

guardianRouter.get("/children", async (req, res) => {
  const g = await guardianOf(req.session!.uid);
  res.json({ children: await Promise.all(g.children.map((c) => profile(c.id))) });
});

guardianRouter.get("/children/:id", async (req, res) => {
  res.json({ child: await profile(await child(req)) });
});

guardianRouter.get("/children/:id/attendance", async (req, res) => {
  res.json(await studentRecords(await child(req), req.query));
});

guardianRouter.get("/children/:id/fees", async (req, res) => {
  res.json(await statement(await child(req)));
});

guardianRouter.get("/children/:id/results", async (req, res) => {
  res.json(await examOverview(await child(req)));
});

guardianRouter.get("/children/:id/routine", async (req, res) => {
  const e = await currentEnrollment(await child(req));
  res.json(e ? await sectionRoutine(e.sectionId) : { section: null, slots: [] });
});
