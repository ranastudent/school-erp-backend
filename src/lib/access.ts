// Record-level access checks. Role checks happen in middleware; these decide
// WHICH records a signed-in user may touch, always from the DB (never from
// IDs or flags the client sends).
import { prisma } from "./db.js";
import { currentYear, HttpError } from "./http.js";
import type { SessionPayload } from "./session.js";

export const forbidden = () => new HttpError(403, "forbidden");

export async function teacherOf(uid: string) {
  const t = await prisma.teacher.findUnique({ where: { userId: uid } });
  if (!t) throw new HttpError(404, "teacher_profile_missing");
  return t;
}

export async function studentOf(uid: string) {
  const s = await prisma.student.findUnique({ where: { userId: uid } });
  if (!s) throw new HttpError(404, "student_profile_missing");
  return s;
}

export async function guardianOf(uid: string) {
  const g = await prisma.guardian.findUnique({ where: { userId: uid }, include: { children: true } });
  if (!g) throw new HttpError(404, "guardian_profile_missing");
  return g;
}

/** How a teacher relates to a section: teaches a subject there and/or is its class teacher. */
export async function teacherSectionLink(teacherId: string, sectionId: string) {
  const [section, teaches] = await Promise.all([
    prisma.section.findUnique({ where: { id: sectionId }, select: { classTeacherId: true } }),
    prisma.sectionSubject.count({ where: { sectionId, teacherId } }),
  ]);
  if (!section) throw new HttpError(404, "section_not_found");
  return { teaches: teaches > 0, classTeacher: section.classTeacherId === teacherId };
}

/** Student's enrollment in the current academic year (with section + class). */
export async function currentEnrollment(studentId: string) {
  const year = await currentYear();
  return prisma.enrollment.findUnique({
    where: { studentId_academicYearId: { studentId, academicYearId: year.id } },
    include: { section: { include: { schoolClass: true } }, academicYear: true },
  });
}

export const isAdminish = (s: SessionPayload) => s.role === "SUPER_ADMIN" || s.role === "HEADMASTER";

/**
 * Throws 403 unless the user may see this student's records:
 * SUPER_ADMIN/HEADMASTER always; ACCOUNTANT when `accountant` is set;
 * TEACHER when class teacher of the student's current section (or, with
 * `subjectTeacher`, teaching any subject there); STUDENT self; GUARDIAN own child.
 */
export async function assertCanViewStudent(
  s: SessionPayload,
  studentId: string,
  opts: { accountant?: boolean; subjectTeacher?: boolean } = {},
) {
  const student = await prisma.student.findUnique({ where: { id: studentId } });
  if (!student) throw new HttpError(404, "student_not_found");
  if (isAdminish(s)) return student;
  if (s.role === "ACCOUNTANT" && opts.accountant) return student;
  if (s.role === "STUDENT" && student.userId === s.uid) return student;
  if (s.role === "GUARDIAN") {
    const g = await prisma.guardian.findUnique({ where: { userId: s.uid } });
    if (g && student.guardianId === g.id) return student;
  }
  if (s.role === "TEACHER") {
    const t = await teacherOf(s.uid);
    const e = await currentEnrollment(studentId);
    if (e) {
      const link = await teacherSectionLink(t.id, e.sectionId);
      if (link.classTeacher || (opts.subjectTeacher && link.teaches)) return student;
    }
  }
  throw forbidden();
}

/** Today's date in Bangladesh (UTC+6) as a UTC-midnight Date. */
export function todayDhaka(): Date {
  const d = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
  return new Date(`${d}T00:00:00.000Z`);
}
