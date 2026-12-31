// Fee math. Dues are always computed at request time:
//   due = Σ invoice.amount (not cancelled) − Σ payments − Σ APPROVED waivers
import type { Prisma } from "@prisma/client";
import { prisma } from "./db.js";

type Tx = Prisma.TransactionClient | typeof prisma;

/** Next human-readable number, e.g. INV-2027-00042. Atomic per key. */
export async function nextNumber(tx: Tx, prefix: string, year: string) {
  const key = `${prefix}-${year}`;
  const c = await tx.counter.upsert({
    where: { key },
    update: { value: { increment: 1 } },
    create: { key, value: 1 },
  });
  return `${key}-${String(c.value).padStart(5, "0")}`;
}

export type Balance = { amount: number; paid: number; waived: number; due: number; status: "PAID" | "PARTIAL" | "UNPAID" | "CANCELLED" };

/** Balance for each invoice id. */
export async function invoiceBalances(invoiceIds: string[], tx: Tx = prisma): Promise<Map<string, Balance>> {
  if (!invoiceIds.length) return new Map();
  const [invoices, pays, waivers] = await Promise.all([
    tx.invoice.findMany({ where: { id: { in: invoiceIds } }, select: { id: true, amount: true, cancelledAt: true } }),
    tx.payment.groupBy({ by: ["invoiceId"], where: { invoiceId: { in: invoiceIds } }, _sum: { amount: true } }),
    tx.waiver.groupBy({
      by: ["invoiceId"],
      where: { invoiceId: { in: invoiceIds }, status: "APPROVED" },
      _sum: { amount: true },
    }),
  ]);
  const paid = new Map(pays.map((p) => [p.invoiceId, p._sum.amount ?? 0]));
  const waived = new Map(waivers.map((w) => [w.invoiceId, w._sum.amount ?? 0]));
  return new Map(
    invoices.map((i) => {
      const p = paid.get(i.id) ?? 0;
      const w = waived.get(i.id) ?? 0;
      const due = i.cancelledAt ? 0 : Math.max(0, i.amount - p - w);
      const status = i.cancelledAt ? "CANCELLED" : due === 0 ? "PAID" : p + w > 0 ? "PARTIAL" : "UNPAID";
      return [i.id, { amount: i.amount, paid: p, waived: w, due, status }];
    }),
  );
}

/** Totals for one student across all (non-cancelled) invoices. */
export async function studentDue(studentId: string, tx: Tx = prisma) {
  const map = await studentDues([studentId], tx);
  return map.get(studentId) ?? { invoiced: 0, paid: 0, waived: 0, due: 0 };
}

/** Totals per student. Students with no invoices are absent from the map. */
export async function studentDues(studentIds: string[] | null, tx: Tx = prisma) {
  const sw = studentIds ? { studentId: { in: studentIds } } : {};
  const [inv, pays, waivers] = await Promise.all([
    tx.invoice.groupBy({ by: ["studentId"], where: { ...sw, cancelledAt: null }, _sum: { amount: true } }),
    tx.payment.groupBy({ by: ["studentId"], where: { ...sw, invoice: { cancelledAt: null } }, _sum: { amount: true } }),
    tx.waiver.groupBy({
      by: ["studentId"],
      where: { ...sw, status: "APPROVED", invoice: { cancelledAt: null } },
      _sum: { amount: true },
    }),
  ]);
  const out = new Map<string, { invoiced: number; paid: number; waived: number; due: number }>();
  for (const r of inv) out.set(r.studentId, { invoiced: r._sum.amount ?? 0, paid: 0, waived: 0, due: 0 });
  for (const r of pays) {
    const o = out.get(r.studentId);
    if (o) o.paid = r._sum.amount ?? 0;
  }
  for (const r of waivers) {
    const o = out.get(r.studentId);
    if (o) o.waived = r._sum.amount ?? 0;
  }
  for (const o of out.values()) o.due = Math.max(0, o.invoiced - o.paid - o.waived);
  return out;
}
