// Online fee payment through SSLCommerz. A student or guardian starts a payment for an invoice;
// the gateway later posts back (browser return + server IPN). Either one triggers `settle`, which
// asks the gateway's validation API and only then records a Payment, so the dues lock opens at once.
import express, { Router } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { currentYear, HttpError, idParam, parse } from "../lib/http.js";
import { invoiceBalances, nextNumber } from "../lib/fees.js";
import { gateway, methodFromCardType, sslConfig } from "../lib/sslcommerz.js";
import { audit, requireAuth, requireRole } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rate-limit.js";
import { assertFeeAccess } from "./fees.js";

export const paymentsRouter = Router();
paymentsRouter.use(express.urlencoded({ extended: false, limit: "100kb" })); // gateway posts forms

/** Demo-account payments are undone after this long, so the public demo keeps its dues. */
export const DEMO_REVERT_MS = 30 * 60_000;
const MIN_AMOUNT = 10; // SSLCommerz minimum (BDT)

// ---- signed-in endpoints --------------------------------------------------------------------
paymentsRouter.get("/online/config", requireAuth, (_req, res) => {
  const c = sslConfig();
  res.json({ enabled: c.enabled, sandbox: c.sandbox, gateway: "SSLCOMMERZ", minAmount: MIN_AMOUNT, demoRevertMinutes: DEMO_REVERT_MS / 60_000 });
});

paymentsRouter.post(
  "/online/init",
  requireAuth,
  requireRole("STUDENT", "GUARDIAN"),
  rateLimit({ windowMs: 10 * 60_000, max: 20, key: "pay-init" }),
  async (req, res) => {
    const d = parse(z.object({ invoiceId: z.string().min(1), amount: z.number().int().positive().optional() }), req.body);
    const s = req.session!;
    const c = sslConfig();
    if (!c.enabled) throw new HttpError(503, "online_payment_disabled");
    if (s.demo) await revertDemoPayments();
    const inv = await prisma.invoice.findUnique({ where: { id: d.invoiceId }, include: { student: { include: { user: true } } } });
    if (!inv) throw new HttpError(404, "invoice_not_found");
    await assertFeeAccess(s, inv.studentId);
    if (inv.cancelledAt) throw new HttpError(409, "invoice_cancelled");
    const due = (await invoiceBalances([inv.id])).get(inv.id)!.due;
    if (due <= 0) throw new HttpError(409, "nothing_due");
    const amount = d.amount ?? due;
    if (amount > due) throw new HttpError(400, "overpayment", { due });
    if (amount < MIN_AMOUNT) throw new HttpError(400, "amount_too_small", { min: MIN_AMOUNT });

    const payer = await prisma.user.findUniqueOrThrow({ where: { id: s.uid } });
    const tranId = `OP${Date.now().toString(36).toUpperCase()}${randomBytes(3).toString("hex").toUpperCase()}`;
    await prisma.onlinePayment.create({
      data: { tranId, invoiceId: inv.id, studentId: inv.studentId, amount, initiatedById: s.uid, isDemo: Boolean(s.demo), sandbox: c.sandbox },
    });
    try {
      const { url } = await gateway.createSession({
        tranId,
        amount,
        productName: `${inv.invoiceNo} ${inv.title} — ${inv.student.user.name}`,
        customer: {
          name: payer.name,
          email: payer.email ?? "no-reply@example.com",
          phone: payer.phone ?? inv.student.user.phone ?? "01700000000",
          address: inv.student.address ?? "Bangladesh",
        },
      });
      await audit(s.uid, "payment.online.init", "OnlinePayment", tranId, { invoiceNo: inv.invoiceNo, amount });
      res.status(201).json({ tranId, url, sandbox: c.sandbox });
    } catch (e) {
      await prisma.onlinePayment.update({ where: { tranId }, data: { status: "FAILED", failReason: e instanceof HttpError ? e.code : "gateway_error" } });
      throw e;
    }
  },
);

/** Status of one online payment (for the page the browser returns to). */
paymentsRouter.get("/online/:tranId", requireAuth, async (req, res) => {
  const op = await prisma.onlinePayment.findUnique({ where: { tranId: idParam(req, "tranId") }, include: { invoice: true } });
  if (!op) return res.status(404).json({ error: "not_found" });
  await assertFeeAccess(req.session!, op.studentId);
  const payment = op.paymentId ? await prisma.payment.findUnique({ where: { id: op.paymentId } }) : null;
  res.json({
    payment: {
      tranId: op.tranId,
      status: op.status,
      amount: op.amount,
      method: payment?.method ?? null,
      receiptNo: payment?.receiptNo ?? null,
      sandbox: op.sandbox,
      isDemo: op.isDemo,
      failReason: op.failReason,
      createdAt: op.createdAt,
      completedAt: op.completedAt,
      invoice: { id: op.invoiceId, invoiceNo: op.invoice.invoiceNo, title: op.invoice.title },
    },
  });
});

// ---- gateway callbacks (no login: trusted only through the validation API) --------------------
const callback = z.object({ tran_id: z.string().min(1).max(64), val_id: z.string().max(100).optional(), status: z.string().max(40).optional() });

paymentsRouter.post("/sslcommerz/return/:result", async (req, res) => {
  const result = idParam(req, "result");
  const d = callback.safeParse(req.body);
  const app = sslConfig().appUrl;
  if (!d.success) return res.redirect(303, `${app}/dashboard/fees?payment=error`);
  const { tran_id, val_id } = d.data;
  if (result === "success" && val_id) {
    await settle(tran_id, val_id).catch(() => undefined);
  } else if (result === "fail" || result === "cancel") {
    await prisma.onlinePayment.updateMany({
      where: { tranId: tran_id, status: "INITIATED" },
      data: { status: result === "fail" ? "FAILED" : "CANCELLED", failReason: result === "fail" ? "gateway_failed" : "cancelled_by_payer", completedAt: new Date() },
    });
  }
  res.redirect(303, `${app}/dashboard/fees?tran=${encodeURIComponent(tran_id)}`);
});

paymentsRouter.post("/sslcommerz/ipn", async (req, res) => {
  const d = callback.safeParse(req.body);
  if (d.success && d.data.val_id && (d.data.status === "VALID" || d.data.status === "VALIDATED")) {
    await settle(d.data.tran_id, d.data.val_id).catch(() => undefined);
  }
  res.json({ ok: true });
});

/**
 * Confirm a payment with SSLCommerz and record it once. Safe to call many times and from both
 * callbacks: the OnlinePayment row is locked and a SUCCESS is never recorded twice.
 */
export async function settle(tranId: string, valId: string) {
  const op = await prisma.onlinePayment.findUnique({ where: { tranId } });
  if (!op) throw new HttpError(404, "not_found");
  if (op.status === "SUCCESS" || op.status === "REVERTED") return op;

  const v = await gateway.validate(valId);
  const ok =
    (v.status === "VALID" || v.status === "VALIDATED") &&
    v.tran_id === tranId &&
    (v.currency ?? "BDT") === "BDT" &&
    Math.round(Number(v.amount)) === op.amount;
  if (!ok) {
    return prisma.onlinePayment.update({
      where: { id: op.id },
      data: { status: "FAILED", failReason: v.status === "UNREACHABLE" ? "validation_unreachable" : "validation_failed", valId },
    });
  }

  const year = await currentYear();
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "OnlinePayment" WHERE id = ${op.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${op.invoiceId} FOR UPDATE`;
    const fresh = await tx.onlinePayment.findUniqueOrThrow({ where: { id: op.id } });
    if (fresh.status === "SUCCESS" || fresh.status === "REVERTED") return fresh;
    const due = (await invoiceBalances([op.invoiceId], tx)).get(op.invoiceId)!.due;
    if (op.amount > due) {
      // Paid at the counter in the meantime: the money needs a refund, not a second receipt.
      return tx.onlinePayment.update({
        where: { id: op.id },
        data: { status: "FAILED", failReason: "overpayment_refund_needed", valId, cardType: v.card_type, bankTranId: v.bank_tran_id, completedAt: new Date() },
      });
    }
    const p = await tx.payment.create({
      data: {
        receiptNo: await nextNumber(tx, "RCP", year.name),
        invoiceId: op.invoiceId,
        studentId: op.studentId,
        amount: op.amount,
        method: methodFromCardType(v.card_type),
        reference: `SSLCommerz ${v.bank_tran_id ?? valId}${op.sandbox ? " (sandbox)" : ""}`.slice(0, 100),
        paidOn: new Date(),
      },
    });
    return tx.onlinePayment.update({
      where: { id: op.id },
      data: { status: "SUCCESS", valId, cardType: v.card_type, bankTranId: v.bank_tran_id, paymentId: p.id, failReason: null, completedAt: new Date() },
    });
  });
  if (out.status === "SUCCESS") await audit(op.initiatedById, "payment.online.success", "OnlinePayment", tranId, { amount: op.amount });
  return out;
}

/** Undo demo-account payments older than DEMO_REVERT_MS so the public demo always has dues to pay. */
export async function revertDemoPayments(now = new Date()) {
  const old = await prisma.onlinePayment.findMany({
    where: { isDemo: true, status: "SUCCESS", completedAt: { lt: new Date(now.getTime() - DEMO_REVERT_MS) } },
  });
  for (const op of old) {
    await prisma.$transaction([
      ...(op.paymentId ? [prisma.payment.deleteMany({ where: { id: op.paymentId } })] : []),
      prisma.onlinePayment.update({ where: { id: op.id }, data: { status: "REVERTED", paymentId: null } }),
    ]);
  }
  return old.length;
}
