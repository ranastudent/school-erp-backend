// People: add and manage students (with their guardians) and teachers, import a class list
// from CSV, reset passwords, promote a section to the next year. Needs `users.manage`
// (SUPER_ADMIN, HEADMASTER). New accounts get a one-time password and must change it on
// first sign-in; the passwords are returned once, in the response, and never stored in clear.
import { Router } from "express";
import bcrypt from "bcryptjs";
import { randomInt } from "node:crypto";
import { z } from "zod";
import type { AcademicYear, Prisma } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { currentYear, dateOnly, HttpError, idParam, institutionId, paging, parse } from "../lib/http.js";
import { audit, requireAuth, requirePermission } from "../middleware/auth.js";

type Tx = Prisma.TransactionClient;
export type Credential = { role: "STUDENT" | "GUARDIAN" | "TEACHER"; name: string; username: string; password: string };

export const peopleRouter = Router();
peopleRouter.use(requireAuth, requirePermission("users.manage"));

// ---- helpers -----------------------------------------------------------------------------
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (l/1, o/0, i)
export function tempPassword(len = 8) {
  let s = "";
  for (let i = 0; i < len; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}
const hashTemp = (p: string) => bcrypt.hash(p, 8);

/** Bangladeshi-style phone: digits with an optional +, spaces and dashes ignored. */
const phone = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^\+?\d{10,14}$/, "invalid_phone"));
const name = z.string().trim().min(2, "name_required").max(120);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => s || undefined)
    .optional();

async function nextSeq(tx: Tx, key: string) {
  const c = await tx.counter.upsert({ where: { key }, update: { value: { increment: 1 } }, create: { key, value: 1 } });
  return c.value;
}
async function usernameFree(tx: Tx, username: string) {
  return !(await tx.user.findUnique({ where: { username }, select: { id: true } }));
}
/** S2027003: year + running number, skipping anything already taken (seeded or hand-made). */
async function newStudentNo(tx: Tx, year: AcademicYear) {
  for (;;) {
    const no = `S${year.name}${String(await nextSeq(tx, `STU-${year.name}`)).padStart(3, "0")}`;
    const taken = await tx.student.findUnique({ where: { studentNo: no }, select: { id: true } });
    if (!taken && (await usernameFree(tx, no.toLowerCase()))) return no;
  }
}
async function newTeacherUsername(tx: Tx, year: AcademicYear) {
  for (;;) {
    const u = `t${year.name}${String(await nextSeq(tx, `TCH-${year.name}`)).padStart(3, "0")}`;
    if (await usernameFree(tx, u)) return u;
  }
}
async function guardianUsername(tx: Tx, ph: string) {
  const base = `g${ph.replace(/\D/g, "")}`;
  for (let i = 0; ; i++) {
    const u = i ? `${base}-${i}` : base;
    if (await usernameFree(tx, u)) return u;
  }
}

async function findGuardianByPhone(tx: Tx | typeof prisma, iid: string, ph: string) {
  return tx.guardian.findFirst({ where: { user: { institutionId: iid, role: "GUARDIAN", phone: ph } }, select: { id: true } });
}

async function nextRoll(tx: Tx | typeof prisma, sectionId: string, yearId: string) {
  const m = await tx.enrollment.aggregate({ where: { sectionId, academicYearId: yearId }, _max: { roll: true } });
  return (m._max.roll ?? 0) + 1;
}

// ---- planning students (shared by single add and CSV import) -----------------------------
const rowSchema = z.object({
  name,
  class: optText(60),
  section: optText(20),
  sectionId: optText(60),
  roll: z
    .union([z.number(), z.string()])
    .optional()
    .transform((v) => (v === undefined || v === "" ? undefined : Number(v)))
    .refine((v) => v === undefined || (Number.isInteger(v) && v >= 1 && v <= 999), "invalid_roll"),
  dob: optText(20),
  gender: z
    .string()
    .trim()
    .optional()
    .transform((s) => normGender(s)),
  address: optText(300),
  phone: z
    .string()
    .optional()
    .transform((s) => s?.trim() || undefined)
    .pipe(phone.optional()),
  guardianName: optText(120),
  guardianPhone: z
    .string()
    .optional()
    .transform((s) => s?.trim() || undefined)
    .pipe(phone.optional()),
  guardianRelation: optText(40),
});
type Row = z.input<typeof rowSchema>;

function normGender(s?: string) {
  const v = (s ?? "").toLowerCase();
  if (!v) return undefined;
  if (["m", "male", "boy", "ছেলে", "পুরুষ"].includes(v)) return "Male";
  if (["f", "female", "girl", "মেয়ে", "মহিলা", "নারী"].includes(v)) return "Female";
  return "Other";
}

type Plan = {
  line: number;
  name: string;
  sectionId: string;
  className: string;
  sectionName: string;
  roll: number;
  dob?: Date;
  gender?: string;
  address?: string;
  phone?: string;
  guardian?: { name: string; phone: string; relation: string; existingId?: string };
};
type Report = { line: number; name: string; className: string | null; sectionName: string | null; roll: number | null; errors: string[] };

async function planStudents(iid: string, year: AcademicYear, rows: Row[], defaultSectionId?: string) {
  const classes = await prisma.schoolClass.findMany({ where: { institutionId: iid }, include: { sections: true } });
  const sectionById = new Map(classes.flatMap((c) => c.sections.map((s) => [s.id, { s, c }] as const)));
  const findSection = (cls?: string, sec?: string) => {
    if (!cls) return undefined;
    const k = cls.trim().toLowerCase();
    const c =
      classes.find((x) => x.name.toLowerCase() === k) ??
      (/^\d+$/.test(k) ? classes.find((x) => x.level === Number(k) || x.name.replace(/\D/g, "") === k) : undefined);
    if (!c) return undefined;
    const s = sec ? c.sections.find((x) => x.name.toLowerCase() === sec.trim().toLowerCase()) : c.sections.length === 1 ? c.sections[0] : undefined;
    return s ? { s, c } : undefined;
  };

  // Rolls already taken this year, per section; filled as rows claim them.
  const taken = new Map<string, Set<number>>();
  const maxRoll = new Map<string, number>();
  const rollsOf = async (sectionId: string) => {
    let set = taken.get(sectionId);
    if (!set) {
      const es = await prisma.enrollment.findMany({ where: { sectionId, academicYearId: year.id }, select: { roll: true } });
      set = new Set(es.map((e) => e.roll));
      taken.set(sectionId, set);
      maxRoll.set(sectionId, Math.max(0, ...set));
    }
    return set;
  };

  const plans: Plan[] = [];
  const reports: Report[] = [];
  const newGuardianByPhone = new Map<string, string>(); // phone → name, one account per phone in a file
  for (const [i, raw] of rows.entries()) {
    const line = i + 1;
    const errors: string[] = [];
    const r = rowSchema.safeParse(raw);
    if (!r.success) {
      for (const iss of r.error.issues) errors.push(iss.message.startsWith("invalid_") || iss.message.endsWith("_required") ? iss.message : `invalid_${String(iss.path[0] ?? "row")}`);
      reports.push({ line, name: String((raw as { name?: unknown })?.name ?? ""), className: null, sectionName: null, roll: null, errors: [...new Set(errors)] });
      continue;
    }
    const d = r.data;
    let dob: Date | undefined;
    if (d.dob) {
      const p = dateOnly.safeParse(d.dob);
      if (p.success) dob = p.data;
      else errors.push("invalid_date");
    }
    const hit = d.sectionId ? sectionById.get(d.sectionId) : d.class ? findSection(d.class, d.section) : defaultSectionId ? sectionById.get(defaultSectionId) : undefined;
    if (!hit) errors.push("unknown_section");
    let roll: number | null = d.roll ?? null;
    if (hit) {
      const set = await rollsOf(hit.s.id);
      if (roll !== null && set.has(roll)) errors.push("roll_taken");
      if (roll === null && !errors.length) roll = (maxRoll.get(hit.s.id) ?? 0) + 1;
      if (roll !== null && !errors.length) {
        set.add(roll);
        maxRoll.set(hit.s.id, Math.max(maxRoll.get(hit.s.id) ?? 0, roll));
      }
    }
    if (d.guardianName && !d.guardianPhone) errors.push("guardian_phone_required");
    let guardian: Plan["guardian"];
    if (d.guardianPhone) {
      const existing = await findGuardianByPhone(prisma, iid, d.guardianPhone);
      const gName = d.guardianName ?? newGuardianByPhone.get(d.guardianPhone) ?? `${d.name}-এর অভিভাবক`;
      if (!existing) newGuardianByPhone.set(d.guardianPhone, gName);
      guardian = { name: gName, phone: d.guardianPhone, relation: d.guardianRelation ?? "Parent", existingId: existing?.id };
    }
    reports.push({ line, name: d.name, className: hit?.c.name ?? null, sectionName: hit?.s.name ?? null, roll, errors });
    if (!errors.length && hit && roll !== null) {
      plans.push({ line, name: d.name, sectionId: hit.s.id, className: hit.c.name, sectionName: hit.s.name, roll, dob, gender: d.gender, address: d.address, phone: d.phone, guardian });
    }
  }
  return { plans, reports, invalid: reports.filter((r) => r.errors.length).length };
}

async function createStudents(iid: string, year: AcademicYear, plans: Plan[]) {
  // Hash outside the transaction: bcrypt is the slow part.
  const pw = await Promise.all(plans.map(async () => { const p = tempPassword(); return { p, h: await hashTemp(p) }; }));
  const gPhones = [...new Set(plans.filter((p) => p.guardian && !p.guardian.existingId).map((p) => p.guardian!.phone))];
  const gPw = new Map(await Promise.all(gPhones.map(async (ph) => { const p = tempPassword(); return [ph, { p, h: await hashTemp(p) }] as const; })));

  return prisma.$transaction(
    async (tx) => {
      const credentials: Credential[] = [];
      const created: { id: string; studentNo: string; name: string; className: string; sectionName: string; roll: number }[] = [];
      const guardianIds = new Map<string, string>();
      for (const [i, p] of plans.entries()) {
        let guardianId = p.guardian?.existingId;
        if (p.guardian && !guardianId) {
          guardianId = guardianIds.get(p.guardian.phone) ?? (await findGuardianByPhone(tx, iid, p.guardian.phone))?.id;
          if (!guardianId) {
            const username = await guardianUsername(tx, p.guardian.phone);
            const g = gPw.get(p.guardian.phone)!;
            const u = await tx.user.create({
              data: { institutionId: iid, username, passwordHash: g.h, role: "GUARDIAN", name: p.guardian.name, phone: p.guardian.phone, mustChangePwd: true, guardian: { create: { relation: p.guardian.relation } } },
              include: { guardian: true },
            });
            guardianId = u.guardian!.id;
            credentials.push({ role: "GUARDIAN", name: u.name, username, password: g.p });
          }
          guardianIds.set(p.guardian.phone, guardianId);
        }
        const studentNo = await newStudentNo(tx, year);
        const username = studentNo.toLowerCase();
        const u = await tx.user.create({
          data: {
            institutionId: iid,
            username,
            passwordHash: pw[i].h,
            role: "STUDENT",
            name: p.name,
            phone: p.phone,
            mustChangePwd: true,
            student: {
              create: {
                studentNo,
                dob: p.dob,
                gender: p.gender,
                address: p.address,
                guardianId,
                enrollments: { create: { sectionId: p.sectionId, academicYearId: year.id, roll: p.roll } },
              },
            },
          },
          include: { student: true },
        });
        created.push({ id: u.student!.id, studentNo, name: p.name, className: p.className, sectionName: p.sectionName, roll: p.roll });
        credentials.push({ role: "STUDENT", name: p.name, username, password: pw[i].p });
      }
      return { created, credentials };
    },
    { timeout: 120_000, maxWait: 20_000 },
  );
}

// ---- students ------------------------------------------------------------------------------
peopleRouter.get("/students", async (req, res) => {
  const iid = await institutionId();
  const year = await currentYear();
  const { skip, take, page, pageSize } = paging(req.query);
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const sectionId = typeof req.query.sectionId === "string" && req.query.sectionId ? req.query.sectionId : undefined;
  const status = req.query.status === "inactive" ? false : req.query.status === "all" ? undefined : true;
  const where: Prisma.StudentWhereInput = {
    user: { institutionId: iid, ...(status === undefined ? {} : { isActive: status }) },
    ...(q ? { OR: [{ studentNo: { contains: q, mode: "insensitive" } }, { user: { name: { contains: q, mode: "insensitive" } } }] } : {}),
    ...(sectionId ? { enrollments: { some: { sectionId, academicYearId: year.id } } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.student.findMany({
      where,
      skip,
      take,
      orderBy: [{ studentNo: "asc" }],
      include: {
        user: { select: { id: true, name: true, username: true, phone: true, isActive: true, mustChangePwd: true } },
        guardian: { select: { id: true, relation: true, user: { select: { name: true, phone: true, username: true } } } },
        enrollments: { where: { academicYearId: year.id }, include: { section: { include: { schoolClass: true } } } },
      },
    }),
    prisma.student.count({ where }),
  ]);
  const items = rows.map((s) => {
    const e = s.enrollments[0];
    return {
      id: s.id,
      userId: s.user.id,
      studentNo: s.studentNo,
      name: s.user.name,
      username: s.user.username,
      phone: s.user.phone,
      isActive: s.user.isActive,
      pendingFirstLogin: s.user.mustChangePwd,
      dob: s.dob,
      gender: s.gender,
      address: s.address,
      enrollment: e ? { sectionId: e.sectionId, className: e.section.schoolClass.name, sectionName: e.section.name, roll: e.roll } : null,
      guardian: s.guardian ? { id: s.guardian.id, name: s.guardian.user.name, phone: s.guardian.user.phone, relation: s.guardian.relation, username: s.guardian.user.username } : null,
    };
  });
  // Section lists read best by roll.
  if (sectionId) items.sort((a, b) => (a.enrollment?.roll ?? 0) - (b.enrollment?.roll ?? 0));
  res.json({ items, total, page, pageSize, year: { id: year.id, name: year.name } });
});

const MAX_IMPORT = 500;
const importSchema = z.object({
  sectionId: z.string().min(1).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).min(1, "no_rows").max(MAX_IMPORT, "too_many_rows"),
});

/** Check a list without saving anything. Demo accounts may call this. */
peopleRouter.post("/students/import/preview", async (req, res) => {
  const d = parse(importSchema, req.body);
  const { reports, plans, invalid } = await planStudents(await institutionId(), await currentYear(), d.rows as Row[], d.sectionId);
  res.json({ valid: plans.length, invalid, rows: reports });
});

peopleRouter.post("/students/import", async (req, res) => {
  const d = parse(importSchema, req.body);
  const iid = await institutionId();
  const year = await currentYear();
  const { reports, plans, invalid } = await planStudents(iid, year, d.rows as Row[], d.sectionId);
  if (invalid) throw new HttpError(400, "import_has_errors", { valid: plans.length, invalid, rows: reports });
  const out = await createStudents(iid, year, plans);
  await audit(req.session!.uid, "students.import", "Student", undefined, { count: out.created.length });
  res.status(201).json(out);
});

peopleRouter.post("/students", async (req, res) => {
  const body = parse(
    z.object({
      name: z.string(),
      sectionId: z.string().min(1),
      roll: z.number().int().optional(),
      dob: z.string().optional(),
      gender: z.string().optional(),
      address: z.string().optional(),
      phone: z.string().optional(),
      guardian: z.object({ name: z.string().optional(), phone: z.string(), relation: z.string().optional() }).optional(),
    }),
    req.body,
  );
  const iid = await institutionId();
  const year = await currentYear();
  const row: Row = {
    name: body.name,
    sectionId: body.sectionId,
    roll: body.roll,
    dob: body.dob,
    gender: body.gender,
    address: body.address,
    phone: body.phone,
    guardianName: body.guardian?.name,
    guardianPhone: body.guardian?.phone,
    guardianRelation: body.guardian?.relation,
  };
  const { plans, reports } = await planStudents(iid, year, [row]);
  if (!plans.length) throw new HttpError(400, reports[0].errors[0] ?? "invalid_input", { errors: reports[0].errors });
  const out = await createStudents(iid, year, plans);
  await audit(req.session!.uid, "student.create", "Student", out.created[0].id);
  res.status(201).json({ student: out.created[0], credentials: out.credentials });
});

peopleRouter.patch("/students/:id", async (req, res) => {
  const d = parse(
    z.object({
      name: name.optional(),
      phone: phone.nullable().optional(),
      dob: dateOnly.nullable().optional(),
      gender: z.string().nullable().optional(),
      address: z.string().trim().max(300).nullable().optional(),
      isActive: z.boolean().optional(),
      sectionId: z.string().min(1).optional(),
      roll: z.number().int().min(1).max(999).optional(),
      guardian: z.object({ name: name.optional(), phone, relation: z.string().trim().max(40).optional() }).nullable().optional(),
    }),
    req.body,
  );
  const iid = await institutionId();
  const year = await currentYear();
  const st = await prisma.student.findFirst({
    where: { id: idParam(req), user: { institutionId: iid } },
    include: { enrollments: { where: { academicYearId: year.id } } },
  });
  if (!st) return res.status(404).json({ error: "not_found" });
  if (d.sectionId) {
    const ok = await prisma.section.findFirst({ where: { id: d.sectionId, schoolClass: { institutionId: iid } } });
    if (!ok) throw new HttpError(400, "unknown_section");
  }
  let credentials: Credential[] = [];
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: st.userId },
      data: { name: d.name, phone: d.phone, isActive: d.isActive },
    });
    let guardianId: string | null | undefined;
    if (d.guardian === null) guardianId = null;
    else if (d.guardian) {
      guardianId = (await findGuardianByPhone(tx, iid, d.guardian.phone))?.id;
      if (!guardianId) {
        const password = tempPassword();
        const username = await guardianUsername(tx, d.guardian.phone);
        const gName = d.guardian.name ?? `${d.name ?? "শিক্ষার্থী"}-এর অভিভাবক`;
        const u = await tx.user.create({
          data: { institutionId: iid, username, passwordHash: await hashTemp(password), role: "GUARDIAN", name: gName, phone: d.guardian.phone, mustChangePwd: true, guardian: { create: { relation: d.guardian.relation ?? "Parent" } } },
          include: { guardian: true },
        });
        guardianId = u.guardian!.id;
        credentials = [{ role: "GUARDIAN", name: gName, username, password }];
      }
    }
    await tx.student.update({
      where: { id: st.id },
      data: { dob: d.dob, gender: d.gender === undefined ? undefined : d.gender === null ? null : normGender(d.gender), address: d.address, guardianId },
    });
    if (d.sectionId || d.roll) {
      const cur = st.enrollments[0];
      const sectionId = d.sectionId ?? cur?.sectionId;
      if (!sectionId) throw new HttpError(400, "unknown_section");
      const roll = d.roll ?? (cur && cur.sectionId === sectionId ? cur.roll : await nextRoll(tx, sectionId, year.id));
      const clash = await tx.enrollment.findFirst({ where: { sectionId, academicYearId: year.id, roll, NOT: { studentId: st.id } } });
      if (clash) throw new HttpError(409, "roll_taken");
      if (cur) await tx.enrollment.update({ where: { id: cur.id }, data: { sectionId, roll } });
      else await tx.enrollment.create({ data: { studentId: st.id, sectionId, academicYearId: year.id, roll } });
    }
  });
  await audit(req.session!.uid, d.isActive === false ? "student.deactivate" : "student.update", "Student", st.id);
  res.json({ ok: true, credentials });
});

/** Move a section's students into a new year's section, keeping their order. */
peopleRouter.post("/promote", async (req, res) => {
  const d = parse(
    z.object({
      fromSectionId: z.string().min(1),
      toSectionId: z.string().min(1),
      toYearId: z.string().min(1),
      exclude: z.array(z.string()).default([]),
    }),
    req.body,
  );
  const iid = await institutionId();
  const from = await currentYear();
  const toYear = await prisma.academicYear.findFirst({ where: { id: d.toYearId, institutionId: iid } });
  if (!toYear) throw new HttpError(400, "unknown_year");
  if (toYear.id === from.id) throw new HttpError(400, "same_year");
  const secs = await prisma.section.findMany({ where: { id: { in: [d.fromSectionId, d.toSectionId] }, schoolClass: { institutionId: iid } } });
  if (secs.length !== new Set([d.fromSectionId, d.toSectionId]).size) throw new HttpError(400, "unknown_section");

  const list = await prisma.enrollment.findMany({
    where: { sectionId: d.fromSectionId, academicYearId: from.id, student: { user: { isActive: true } } },
    orderBy: { roll: "asc" },
    select: { studentId: true },
  });
  const out = await prisma.$transaction(async (tx) => {
    let roll = (await nextRoll(tx, d.toSectionId, toYear.id)) - 1;
    const already = new Set(
      (await tx.enrollment.findMany({ where: { academicYearId: toYear.id, studentId: { in: list.map((e) => e.studentId) } }, select: { studentId: true } })).map((e) => e.studentId),
    );
    let promoted = 0;
    let skipped = 0;
    for (const e of list) {
      if (d.exclude.includes(e.studentId) || already.has(e.studentId)) {
        skipped++;
        continue;
      }
      await tx.enrollment.create({ data: { studentId: e.studentId, sectionId: d.toSectionId, academicYearId: toYear.id, roll: ++roll } });
      promoted++;
    }
    return { promoted, skipped };
  });
  await audit(req.session!.uid, "students.promote", "Section", d.fromSectionId, { ...out, toSectionId: d.toSectionId, toYear: toYear.name });
  res.json(out);
});

// ---- teachers ------------------------------------------------------------------------------
peopleRouter.get("/teachers", async (req, res) => {
  const iid = await institutionId();
  const status = req.query.status === "inactive" ? false : req.query.status === "all" ? undefined : true;
  const rows = await prisma.teacher.findMany({
    where: { user: { institutionId: iid, ...(status === undefined ? {} : { isActive: status }) } },
    orderBy: { joinedOn: "asc" },
    include: {
      user: { select: { id: true, name: true, username: true, phone: true, email: true, isActive: true, mustChangePwd: true } },
      classTeacherOf: { include: { schoolClass: { select: { name: true } } } },
      _count: { select: { subjects: true } },
    },
  });
  res.json({
    items: rows.map((t) => ({
      id: t.id,
      userId: t.user.id,
      name: t.user.name,
      username: t.user.username,
      phone: t.user.phone,
      email: t.user.email,
      isActive: t.user.isActive,
      pendingFirstLogin: t.user.mustChangePwd,
      designation: t.designation,
      qualification: t.qualification,
      experienceYrs: t.experienceYrs,
      showOnWebsite: t.showOnWebsite,
      classTeacherOf: t.classTeacherOf.map((s) => `${s.schoolClass.name} ${s.name}`),
      subjectCount: t._count.subjects,
    })),
  });
});

const teacherFields = {
  designation: z.string().trim().min(1).max(80),
  qualification: z.string().trim().min(1).max(120),
  experienceYrs: z.number().int().min(0).max(60),
};

peopleRouter.post("/teachers", async (req, res) => {
  const d = parse(
    z.object({
      name,
      ...teacherFields,
      experienceYrs: teacherFields.experienceYrs.default(0),
      phone: phone.optional(),
      email: z.email().optional(),
      showOnWebsite: z.boolean().default(true),
    }),
    req.body,
  );
  const iid = await institutionId();
  const year = await currentYear();
  if (d.phone && (await prisma.user.findFirst({ where: { institutionId: iid, role: "TEACHER", phone: d.phone } }))) {
    throw new HttpError(409, "phone_in_use");
  }
  const password = tempPassword();
  const hash = await hashTemp(password);
  const t = await prisma.$transaction(async (tx) => {
    const username = await newTeacherUsername(tx, year);
    return tx.user.create({
      data: {
        institutionId: iid,
        username,
        passwordHash: hash,
        role: "TEACHER",
        name: d.name,
        phone: d.phone,
        email: d.email,
        mustChangePwd: true,
        teacher: { create: { designation: d.designation, qualification: d.qualification, experienceYrs: d.experienceYrs, showOnWebsite: d.showOnWebsite } },
      },
      include: { teacher: true },
    });
  });
  await audit(req.session!.uid, "teacher.create", "Teacher", t.teacher!.id);
  res.status(201).json({
    teacher: { id: t.teacher!.id, name: t.name, username: t.username, designation: d.designation },
    credentials: [{ role: "TEACHER", name: t.name, username: t.username, password }] satisfies Credential[],
  });
});

peopleRouter.patch("/teachers/:id", async (req, res) => {
  const d = parse(
    z.object({
      name: name.optional(),
      designation: teacherFields.designation.optional(),
      qualification: teacherFields.qualification.optional(),
      experienceYrs: teacherFields.experienceYrs.optional(),
      phone: phone.nullable().optional(),
      email: z.email().nullable().optional(),
      isActive: z.boolean().optional(),
      showOnWebsite: z.boolean().optional(),
    }),
    req.body,
  );
  const t = await prisma.teacher.findFirst({ where: { id: idParam(req), user: { institutionId: await institutionId() } } });
  if (!t) return res.status(404).json({ error: "not_found" });
  await prisma.$transaction([
    prisma.user.update({ where: { id: t.userId }, data: { name: d.name, phone: d.phone, email: d.email, isActive: d.isActive } }),
    prisma.teacher.update({
      where: { id: t.id },
      // A teacher who leaves is also taken off the public website.
      data: { designation: d.designation, qualification: d.qualification, experienceYrs: d.experienceYrs, showOnWebsite: d.isActive === false ? false : d.showOnWebsite },
    }),
  ]);
  await audit(req.session!.uid, d.isActive === false ? "teacher.deactivate" : "teacher.update", "Teacher", t.id);
  res.json({ ok: true });
});

// ---- passwords -----------------------------------------------------------------------------
peopleRouter.post("/users/:id/reset-password", async (req, res) => {
  const u = await prisma.user.findFirst({ where: { id: idParam(req), institutionId: await institutionId() } });
  if (!u) return res.status(404).json({ error: "not_found" });
  if (!["STUDENT", "GUARDIAN", "TEACHER", "ACCOUNTANT"].includes(u.role)) throw new HttpError(403, "forbidden");
  if (u.isDemo) throw new HttpError(409, "demo_account");
  const password = tempPassword();
  await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashTemp(password), mustChangePwd: true } });
  await audit(req.session!.uid, "user.reset_password", "User", u.id);
  res.json({ credentials: [{ role: u.role, name: u.name, username: u.username, password }] });
});
