// Fees: heads, class fee structure, invoices, payments + receipts, waivers,
// dues and the accounts summary. Writes: ACCOUNTANT (`fees.manage`);
// waiver decisions: HEADMASTER (`fees.waive_approve`); reads: `fees.view`.
// Students/guardians read only their own (children's) statements.
import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { currentYear, dateOnly, HttpError, idParam, institutionId, isoDate, paging, parse, ymd } from "../lib/http.js";
import { currentEnrollment, forbidden, guardianOf, studentOf, todayDhaka } from "../lib/access.js";
import { invoiceBalances, nextNumber, studentDue, studentDues } from "../lib/fees.js";
import type { SessionPayload } from "../lib/session.js";
import { audit, requireAuth, requirePermission, requireRole } from "../middleware/auth.js";

export const feesRouter = Router();
feesRouter.use(requireAuth);

const view = requirePermission("fees.view");
const manage = requirePermission("fees.manage");
const taka = z.number().int().positive().max(10_000_000);
const METHODS = ["CASH", "BKASH", "NAGAD", "ROCKET", "BANK", "CARD", "OTHER"] as const;

/** Staff with fees.view: any student. Student: self. Guardian: own child. Others 403. */
export async function assertFeeAccess(s: SessionPayload, studentId: string) {
  const st = await prisma.student.findUnique({ where: { id: studentId } });
  if (!st) throw new HttpError(404, "student_not_found");
  if (["SUPER_ADMIN", "HEADMASTER", "ACCOUNTANT"].includes(s.role)) return st;
  if (s.role === "STUDENT" && st.userId === s.uid) return st;
  if (s.role === "GUARDIAN" && st.guardianId === (await guardianOf(s.uid)).id) return st;
  throw forbidden();
}

// ---- Fee heads -------------------------------------------------------------
feesRouter.get("/heads", view, async (_req, res) => {
  const heads = await prisma.feeHead.findMany({
    where: { institutionId: await institutionId() },
    orderBy: { code: "asc" },
    omit: { institutionId: true },
  });
  res.json({ heads });
});

const headSchema = z.object({
  code: z.string().trim().min(1).max(20).toUpperCase(),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().default(true),
});
feesRouter.post("/heads", manage, async (req, res) => {
  const d = parse(headSchema, req.body);
  const head = await prisma.feeHead.create({ data: { ...d, institutionId: await institutionId() } });
  res.status(201).json({ head });
});
feesRouter.patch("/heads/:id", manage, async (req, res) => {
  const d = parse(headSchema.partial().extend({ isActive: z.boolean().optional() }), req.body);
  const head = await prisma.feeHead.update({ where: { id: idParam(req) }, data: d });
  res.json({ head });
});

// ---- Fee structure (per class, per academic year) --------------------------
async function yearFrom(id: unknown) {
  if (typeof id === "string" && id) {
    const y = await prisma.academicYear.findUnique({ where: { id } });
    if (!y) throw new HttpError(404, "academic_year_not_found");
    return y;
  }
  return currentYear();
}

feesRouter.get("/structure", view, async (req, res) => {
  const year = await yearFrom(req.query.academicYearId);
  const classId = typeof req.query.classId === "string" ? req.query.classId : undefined;
  const rows = await prisma.feeStructure.findMany({
    where: { academicYearId: year.id, ...(classId ? { classId } : {}) },
    include: { feeHead: true, schoolClass: true },
    orderBy: [{ schoolClass: { level: "asc" } }, { feeHead: { code: "asc" } }],
  });
  res.json({
    academicYear: { id: year.id, name: year.name },
    items: rows.map((r) => ({
      id: r.id,
      classId: r.classId,
      className: r.schoolClass.name,
      feeHeadId: r.feeHeadId,
      feeHead: { code: r.feeHead.code, name: r.feeHead.name },
      amount: r.amount,
    })),
  });
});

feesRouter.put("/structure", manage, async (req, res) => {
  const d = parse(
    z.object({
      classId: z.string().min(1),
      academicYearId: z.string().min(1).optional(),
      items: z.array(z.object({ feeHeadId: z.string().min(1), amount: taka })).max(50),
    }),
    req.body,
  );
  const year = await yearFrom(d.academicYearId);
  if (new Set(d.items.map((i) => i.feeHeadId)).size !== d.items.length) throw new HttpError(400, "duplicate_fee_head");
  await prisma.$transaction([
    prisma.feeStructure.deleteMany({
      where: { academicYearId: year.id, classId: d.classId, feeHeadId: { notIn: d.items.map((i) => i.feeHeadId) } },
    }),
    ...d.items.map((i) =>
      prisma.feeStructure.upsert({
        where: { academicYearId_classId_feeHeadId: { academicYearId: year.id, classId: d.classId, feeHeadId: i.feeHeadId } },
        update: { amount: i.amount },
        create: { academicYearId: year.id, classId: d.classId, feeHeadId: i.feeHeadId, amount: i.amount },
      }),
    ),
  ]);
  await audit(req.session!.uid, "fees.structure.update", "SchoolClass", d.classId, { year: year.name });
  res.json({ ok: true });
});

// ---- Invoices ----------------------------------------------------------------
const invoiceInclude = {
  items: { include: { feeHead: { select: { code: true, name: true } } } },
  student: { select: { id: true, studentNo: true, user: { select: { name: true } } } },
} satisfies Prisma.InvoiceInclude;
type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

async function invoiceViews(rows: InvoiceRow[]) {
  const bal = await invoiceBalances(rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    invoiceNo: r.invoiceNo,
    title: r.title,
    issuedOn: r.issuedOn,
    dueOn: ymd(r.dueOn),
    cancelledAt: r.cancelledAt,
    student: { id: r.student.id, studentNo: r.student.studentNo, name: r.student.user.name },
    items: r.items.map((i) => ({ id: i.id, description: i.description, amount: i.amount, feeHead: i.feeHead })),
    ...bal.get(r.id)!,
    overdue: !r.cancelledAt && bal.get(r.id)!.due > 0 && r.dueOn < todayDhaka(),
  }));
}

const itemSchema = z.object({
  feeHeadId: z.string().min(1).nullable().optional(),
  description: z.string().trim().min(1).max(200),
  amount: taka,
});

feesRouter.post("/invoices", manage, async (req, res) => {
  const d = parse(
    z.object({ studentId: z.string().min(1), title: z.string().trim().min(1).max(150), dueOn: dateOnly, items: z.array(itemSchema).min(1).max(30) }),
    req.body,
  );
  const st = await prisma.student.findUnique({ where: { id: d.studentId } });
  if (!st) throw new HttpError(404, "student_not_found");
  const year = await currentYear();
  const inv = await prisma.$transaction(async (tx) =>
    tx.invoice.create({
      data: {
        invoiceNo: await nextNumber(tx, "INV", year.name),
        studentId: st.id,
        academicYearId: year.id,
        title: d.title,
        dueOn: d.dueOn,
        amount: d.items.reduce((a, i) => a + i.amount, 0),
        createdById: req.session!.uid,
        items: { create: d.items.map((i) => ({ ...i, feeHeadId: i.feeHeadId ?? null })) },
      },
      include: invoiceInclude,
    }),
  );
  await audit(req.session!.uid, "fees.invoice.create", "Invoice", inv.id, { amount: inv.amount });
  res.status(201).json({ invoice: (await invoiceViews([inv]))[0] });
});

/** Bulk-create invoices for every student of a class from its fee structure. Idempotent per (student, title). */
feesRouter.post("/invoices/generate", manage, async (req, res) => {
  const d = parse(
    z.object({
      classId: z.string().min(1),
      title: z.string().trim().min(1).max(150),
      dueOn: dateOnly,
      feeHeadIds: z.array(z.string().min(1)).min(1).optional(),
    }),
    req.body,
  );
  const year = await currentYear();
  const structure = await prisma.feeStructure.findMany({
    where: { academicYearId: year.id, classId: d.classId, ...(d.feeHeadIds ? { feeHeadId: { in: d.feeHeadIds } } : {}) },
    include: { feeHead: true },
  });
  if (!structure.length) throw new HttpError(400, "no_fee_structure");
  const enrollments = await prisma.enrollment.findMany({
    where: { academicYearId: year.id, section: { classId: d.classId } },
    select: { studentId: true },
  });
  const existing = new Set(
    (
      await prisma.invoice.findMany({
        where: { title: d.title, studentId: { in: enrollments.map((e) => e.studentId) } },
        select: { studentId: true },
      })
    ).map((i) => i.studentId),
  );
  const amount = structure.reduce((a, s) => a + s.amount, 0);
  let created = 0;
  for (const e of enrollments) {
    if (existing.has(e.studentId)) continue;
    await prisma.$transaction(async (tx) =>
      tx.invoice.create({
        data: {
          invoiceNo: await nextNumber(tx, "INV", year.name),
          studentId: e.studentId,
          academicYearId: year.id,
          title: d.title,
          dueOn: d.dueOn,
          amount,
          createdById: req.session!.uid,
          items: { create: structure.map((s) => ({ feeHeadId: s.feeHeadId, description: s.feeHead.name, amount: s.amount })) },
        },
      }),
    );
    created++;
  }
  await audit(req.session!.uid, "fees.invoice.generate", "SchoolClass", d.classId, { title: d.title, created });
  res.status(201).json({ created, skipped: enrollments.length - created, amountPerStudent: amount });
});

feesRouter.get("/invoices", view, async (req, res) => {
  const q = parse(
    z.object({
      studentId: z.string().optional(),
      classId: z.string().optional(),
      status: z.enum(["UNPAID", "PARTIAL", "PAID", "CANCELLED"]).optional(),
    }),
    { studentId: req.query.studentId || undefined, classId: req.query.classId || undefined, status: req.query.status || undefined },
  );
  const where: Prisma.InvoiceWhereInput = {
    ...(q.studentId ? { studentId: q.studentId } : {}),
    ...(q.classId ? { student: { enrollments: { some: { section: { classId: q.classId } } } } } : {}),
    ...(q.status === "CANCELLED" ? { cancelledAt: { not: null } } : q.status ? { cancelledAt: null } : {}),
  };
  const rows = await prisma.invoice.findMany({ where, include: invoiceInclude, orderBy: { issuedOn: "desc" } });
  let items = await invoiceViews(rows);
  if (q.status) items = items.filter((i) => i.status === q.status);
  const { skip, take, page, pageSize } = paging(req.query);
  res.json({ items: items.slice(skip, skip + take), total: items.length, page, pageSize });
});

feesRouter.get("/invoices/:id", async (req, res) => {
  const inv = await prisma.invoice.findUnique({
    where: { id: idParam(req) },
    include: {
      ...invoiceInclude,
      payments: { orderBy: { paidOn: "asc" } },
      waivers: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!inv) throw new HttpError(404, "not_found");
  await assertFeeAccess(req.session!, inv.studentId);
  res.json({
    invoice: {
      ...(await invoiceViews([inv]))[0],
      payments: inv.payments.map((p) => ({ id: p.id, receiptNo: p.receiptNo, amount: p.amount, method: p.method, reference: p.reference, paidOn: p.paidOn })),
      waivers: inv.waivers.map((w) => ({ id: w.id, amount: w.amount, reason: w.reason, status: w.status, decidedAt: w.decidedAt })),
    },
  });
});

feesRouter.post("/invoices/:id/cancel", manage, async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(1).max(300) }), req.body);
  const inv = await prisma.invoice.findUnique({ where: { id: idParam(req) }, include: { _count: { select: { payments: true } } } });
  if (!inv) throw new HttpError(404, "not_found");
  if (inv.cancelledAt) throw new HttpError(409, "already_cancelled");
  if (inv._count.payments) throw new HttpError(409, "has_payments");
  await prisma.$transaction([
    prisma.invoice.update({ where: { id: inv.id }, data: { cancelledAt: new Date(), cancelReason: reason } }),
    prisma.waiver.updateMany({ where: { invoiceId: inv.id, status: "PENDING" }, data: { status: "REJECTED", decisionNote: "invoice cancelled" } }),
  ]);
  await audit(req.session!.uid, "fees.invoice.cancel", "Invoice", inv.id, { reason });
  res.json({ ok: true });
});

// ---- Payments & receipts -----------------------------------------------------
async function receipt(receiptNo: string) {
  const p = await prisma.payment.findUnique({
    where: { receiptNo },
    include: { invoice: true, receivedBy: { select: { name: true } }, student: { include: { user: { select: { name: true } } } } },
  });
  if (!p) return null;
  const [bal, e, inst] = await Promise.all([
    invoiceBalances([p.invoiceId]),
    currentEnrollment(p.studentId),
    prisma.institution.findFirst({ select: { name: true, nameBn: true, address: true, phone: true, logoUrl: true } }),
  ]);
  return {
    receiptNo: p.receiptNo,
    paidOn: p.paidOn,
    amount: p.amount,
    method: p.method,
    reference: p.reference,
    receivedBy: p.receivedBy?.name ?? null,
    institution: inst,
    student: {
      id: p.studentId,
      studentNo: p.student.studentNo,
      name: p.student.user.name,
      className: e?.section.schoolClass.name ?? null,
      section: e?.section.name ?? null,
      roll: e?.roll ?? null,
    },
    invoice: { id: p.invoiceId, invoiceNo: p.invoice.invoiceNo, title: p.invoice.title, ...bal.get(p.invoiceId)! },
  };
}

feesRouter.post("/payments", manage, async (req, res) => {
  const d = parse(
    z.object({
      invoiceId: z.string().min(1),
      amount: taka,
      method: z.enum(METHODS),
      reference: z.string().trim().max(100).nullable().optional(),
      paidOn: isoDate.optional(),
    }),
    req.body,
  );
  const year = await currentYear();
  const payment = await prisma.$transaction(async (tx) => {
    // Lock the invoice row so two concurrent payments cannot overpay it.
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${d.invoiceId} FOR UPDATE`;
    const inv = await tx.invoice.findUnique({ where: { id: d.invoiceId } });
    if (!inv) throw new HttpError(404, "invoice_not_found");
    if (inv.cancelledAt) throw new HttpError(409, "invoice_cancelled");
    const due = (await invoiceBalances([inv.id], tx)).get(inv.id)!.due;
    if (d.amount > due) throw new HttpError(400, "overpayment", { due });
    return tx.payment.create({
      data: {
        receiptNo: await nextNumber(tx, "RCP", year.name),
        invoiceId: inv.id,
        studentId: inv.studentId,
        amount: d.amount,
        method: d.method,
        reference: d.reference ?? null,
        paidOn: d.paidOn ?? new Date(),
        receivedById: req.session!.uid,
      },
    });
  });
  await audit(req.session!.uid, "fees.payment.create", "Payment", payment.id, {
    receiptNo: payment.receiptNo,
    amount: payment.amount,
    invoiceId: payment.invoiceId,
  });
  res.status(201).json({ receipt: await receipt(payment.receiptNo) });
});

feesRouter.get("/payments", view, async (req, res) => {
  const q = parse(
    z.object({ from: dateOnly.optional(), to: dateOnly.optional(), method: z.enum(METHODS).optional(), studentId: z.string().optional() }),
    { from: req.query.from || undefined, to: req.query.to || undefined, method: req.query.method || undefined, studentId: req.query.studentId || undefined },
  );
  const where: Prisma.PaymentWhereInput = {
    ...(q.method ? { method: q.method } : {}),
    ...(q.studentId ? { studentId: q.studentId } : {}),
    ...(q.from || q.to
      ? { paidOn: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lt: new Date(q.to.getTime() + 86_400_000) } : {}) } }
      : {}),
  };
  const { skip, take, page, pageSize } = paging(req.query);
  const [total, sum, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.aggregate({ where, _sum: { amount: true } }),
    prisma.payment.findMany({
      where,
      include: { invoice: { select: { invoiceNo: true, title: true } }, student: { include: { user: { select: { name: true } } } }, receivedBy: { select: { name: true } } },
      orderBy: { paidOn: "desc" },
      skip,
      take,
    }),
  ]);
  res.json({
    items: rows.map((p) => ({
      id: p.id,
      receiptNo: p.receiptNo,
      amount: p.amount,
      method: p.method,
      reference: p.reference,
      paidOn: p.paidOn,
      invoice: p.invoice,
      student: { id: p.studentId, studentNo: p.student.studentNo, name: p.student.user.name },
      receivedBy: p.receivedBy?.name ?? null,
    })),
    totalAmount: sum._sum.amount ?? 0,
    total,
    page,
    pageSize,
  });
});

feesRouter.get("/receipts/:receiptNo", async (req, res) => {
  const r = await receipt(idParam(req, "receiptNo"));
  if (!r) throw new HttpError(404, "not_found");
  await assertFeeAccess(req.session!, r.student.id);
  res.json({ receipt: r });
});

// ---- Waivers -------------------------------------------------------------------
feesRouter.post("/waivers", requireRole("ACCOUNTANT", "HEADMASTER"), async (req, res) => {
  const d = parse(z.object({ invoiceId: z.string().min(1), amount: taka, reason: z.string().trim().min(3).max(500) }), req.body);
  const inv = await prisma.invoice.findUnique({ where: { id: d.invoiceId } });
  if (!inv) throw new HttpError(404, "invoice_not_found");
  if (inv.cancelledAt) throw new HttpError(409, "invoice_cancelled");
  const due = (await invoiceBalances([inv.id])).get(inv.id)!.due;
  if (d.amount > due) throw new HttpError(400, "exceeds_due", { due });
  const waiver = await prisma.waiver.create({
    data: { ...d, studentId: inv.studentId, requestedById: req.session!.uid },
  });
  await audit(req.session!.uid, "fees.waiver.request", "Waiver", waiver.id, { amount: d.amount, invoiceId: inv.id });
  res.status(201).json({ waiver });
});

feesRouter.get("/waivers", view, async (req, res) => {
  const status = parse(z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(), req.query.status || undefined);
  const rows = await prisma.waiver.findMany({
    where: status ? { status } : {},
    include: {
      invoice: { select: { invoiceNo: true, title: true, amount: true } },
      student: { include: { user: { select: { name: true } } } },
      requestedBy: { select: { name: true } },
      decidedBy: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  res.json({
    items: rows.map((w) => ({
      id: w.id,
      amount: w.amount,
      reason: w.reason,
      status: w.status,
      createdAt: w.createdAt,
      decidedAt: w.decidedAt,
      decisionNote: w.decisionNote,
      invoice: { id: w.invoiceId, ...w.invoice },
      student: { id: w.studentId, studentNo: w.student.studentNo, name: w.student.user.name },
      requestedBy: w.requestedBy?.name ?? null,
      decidedBy: w.decidedBy?.name ?? null,
    })),
  });
});

async function decide(req: import("express").Request, approve: boolean) {
  const { note } = parse(z.object({ note: z.string().trim().max(500).optional() }), req.body ?? {});
  const id = idParam(req);
  return prisma.$transaction(async (tx) => {
    const w = await tx.waiver.findUnique({ where: { id } });
    if (!w) throw new HttpError(404, "not_found");
    if (w.status !== "PENDING") throw new HttpError(409, "already_decided");
    if (approve) {
      await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${w.invoiceId} FOR UPDATE`;
      const due = (await invoiceBalances([w.invoiceId], tx)).get(w.invoiceId)!.due;
      if (w.amount > due) throw new HttpError(409, "exceeds_due", { due });
    }
    return tx.waiver.update({
      where: { id },
      data: { status: approve ? "APPROVED" : "REJECTED", decidedById: req.session!.uid, decidedAt: new Date(), decisionNote: note ?? null },
    });
  });
}

feesRouter.post("/waivers/:id/approve", requirePermission("fees.waive_approve"), async (req, res) => {
  const waiver = await decide(req, true);
  await audit(req.session!.uid, "fees.waiver.approve", "Waiver", waiver.id, { amount: waiver.amount });
  res.json({ waiver });
});
feesRouter.post("/waivers/:id/reject", requirePermission("fees.waive_approve"), async (req, res) => {
  const waiver = await decide(req, false);
  await audit(req.session!.uid, "fees.waiver.reject", "Waiver", waiver.id);
  res.json({ waiver });
});

// ---- Dues, statements, summary --------------------------------------------------
feesRouter.get("/dues", view, async (req, res) => {
  const year = await currentYear();
  const classId = typeof req.query.classId === "string" && req.query.classId ? req.query.classId : undefined;
  const sectionId = typeof req.query.sectionId === "string" && req.query.sectionId ? req.query.sectionId : undefined;
  const enrollments = await prisma.enrollment.findMany({
    where: { academicYearId: year.id, ...(sectionId ? { sectionId } : {}), ...(classId ? { section: { classId } } : {}) },
    include: { student: { include: { user: { select: { name: true } } } }, section: { include: { schoolClass: true } } },
    orderBy: [{ section: { schoolClass: { level: "asc" } } }, { roll: "asc" }],
  });
  const dues = await studentDues(enrollments.map((e) => e.studentId));
  const items = enrollments
    .map((e) => ({
      studentId: e.studentId,
      studentNo: e.student.studentNo,
      name: e.student.user.name,
      className: e.section.schoolClass.name,
      section: e.section.name,
      roll: e.roll,
      ...(dues.get(e.studentId) ?? { invoiced: 0, paid: 0, waived: 0, due: 0 }),
    }))
    .filter((x) => x.due > 0);
  res.json({ items, totalDue: items.reduce((a, x) => a + x.due, 0) });
});

export async function statement(studentId: string) {
  const rows = await prisma.invoice.findMany({ where: { studentId }, include: invoiceInclude, orderBy: { issuedOn: "desc" } });
  return { studentId, totals: await studentDue(studentId), invoices: await invoiceViews(rows) };
}

feesRouter.get("/me", requireRole("STUDENT"), async (req, res) => {
  res.json(await statement((await studentOf(req.session!.uid)).id));
});

feesRouter.get("/students/:id", async (req, res) => {
  const st = await assertFeeAccess(req.session!, idParam(req));
  res.json(await statement(st.id));
});

export async function accountsSummary() {
  const today = todayDhaka();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  // Payment.paidOn is a timestamp; shift Dhaka day bounds back 6 h to UTC.
  const shift = (d: Date) => new Date(d.getTime() - 6 * 3600_000);
  const [invoiced, collected, waived, todaySum, monthSum, byMethod, pendingWaivers, dues, recent] = await Promise.all([
    prisma.invoice.aggregate({ where: { cancelledAt: null }, _sum: { amount: true }, _count: true }),
    prisma.payment.aggregate({ where: { invoice: { cancelledAt: null } }, _sum: { amount: true }, _count: true }),
    prisma.waiver.aggregate({ where: { status: "APPROVED", invoice: { cancelledAt: null } }, _sum: { amount: true } }),
    prisma.payment.aggregate({ where: { paidOn: { gte: shift(today), lt: shift(tomorrow) } }, _sum: { amount: true } }),
    prisma.payment.aggregate({ where: { paidOn: { gte: shift(monthStart), lt: shift(tomorrow) } }, _sum: { amount: true } }),
    prisma.payment.groupBy({ by: ["method"], _sum: { amount: true }, _count: true }),
    prisma.waiver.count({ where: { status: "PENDING" } }),
    studentDues(null),
    prisma.payment.findMany({
      take: 10,
      orderBy: { paidOn: "desc" },
      include: { student: { include: { user: { select: { name: true } } } } },
    }),
  ]);
  const inv = invoiced._sum.amount ?? 0;
  const col = collected._sum.amount ?? 0;
  const wv = waived._sum.amount ?? 0;
  return {
    invoiced: inv,
    invoiceCount: invoiced._count,
    collected: col,
    paymentCount: collected._count,
    waived: wv,
    outstanding: Math.max(0, inv - col - wv),
    collectedToday: todaySum._sum.amount ?? 0,
    collectedThisMonth: monthSum._sum.amount ?? 0,
    studentsWithDues: [...dues.values()].filter((d) => d.due > 0).length,
    pendingWaivers,
    byMethod: byMethod.map((m) => ({ method: m.method, amount: m._sum.amount ?? 0, count: m._count })),
    recentPayments: recent.map((p) => ({
      receiptNo: p.receiptNo,
      amount: p.amount,
      method: p.method,
      paidOn: p.paidOn,
      student: { id: p.studentId, name: p.student.user.name, studentNo: p.student.studentNo },
    })),
  };
}

feesRouter.get("/summary", view, async (_req, res) => {
  res.json(await accountsSummary());
});
