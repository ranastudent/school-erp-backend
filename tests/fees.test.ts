// Phase 4: fees, invoices, payments, waivers, dues, receipts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";
import { fixtures } from "./fixtures.js";

let f: Awaited<ReturnType<typeof fixtures>>;
const TITLE = `TEST exam fee ${Date.now()}`;
const acc = as("accountant");
const hm = as("headmaster");
const anon = as(null);

beforeAll(async () => {
  f = await fixtures();
});
afterAll(async () => {
  const ids = (await prisma.invoice.findMany({ where: { title: { startsWith: "TEST " } }, select: { id: true } })).map((i) => i.id);
  await prisma.payment.deleteMany({ where: { invoiceId: { in: ids } } });
  await prisma.waiver.deleteMany({ where: { invoiceId: { in: ids } } });
  await prisma.invoice.deleteMany({ where: { id: { in: ids } } });
  await prisma.feeHead.deleteMany({ where: { code: "TSTFEE" } });
  await prisma.$disconnect();
});

describe("fee heads and structure", () => {
  it("accountant manages heads; headmaster reads; teacher/student forbidden", async () => {
    const c = await acc.post("/api/fees/heads", { code: "tstfee", name: "Test fee" });
    expect(c.status).toBe(201);
    expect(c.body.head.code).toBe("TSTFEE");
    expect((await acc.post("/api/fees/heads", { code: "TSTFEE", name: "dup" })).status).toBe(409);
    expect((await hm.get("/api/fees/heads")).status).toBe(200);
    expect((await hm.post("/api/fees/heads", { code: "X", name: "x" })).status).toBe(403);
    expect((await as("teacher1").get("/api/fees/heads")).status).toBe(403);
    expect((await as("student1").get("/api/fees/heads")).status).toBe(403);
    expect((await anon.get("/api/fees/heads")).status).toBe(401);
  });

  it("structure lists class amounts", async () => {
    const r = await acc.get(`/api/fees/structure?classId=${f.nineA.classId}`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((i: { feeHead: { code: string } }) => i.feeHead.code).sort()).toEqual(["EXM", "TUI"]);
  });
});

describe("invoices, payments, waivers", () => {
  let invoiceId = "";

  it("generates class invoices from the structure, idempotently", async () => {
    const exm = (await acc.get("/api/fees/heads")).body.heads.find((h: { code: string }) => h.code === "EXM");
    const g = await acc.post("/api/fees/invoices/generate", {
      classId: f.nineA.classId,
      title: TITLE,
      dueOn: "2027-02-01",
      feeHeadIds: [exm.id],
    });
    expect(g.status).toBe(201);
    expect(g.body).toMatchObject({ created: 2, skipped: 0, amountPerStudent: 400 });
    const again = await acc.post("/api/fees/invoices/generate", {
      classId: f.nineA.classId,
      title: TITLE,
      dueOn: "2027-02-01",
      feeHeadIds: [exm.id],
    });
    expect(again.body).toMatchObject({ created: 0, skipped: 2 });
    const list = await acc.get(`/api/fees/invoices?studentId=${f.student1.id}&status=UNPAID`);
    const inv = list.body.items.find((i: { title: string }) => i.title === TITLE);
    expect(inv).toMatchObject({ amount: 400, paid: 0, due: 400, status: "UNPAID" });
    expect(inv.invoiceNo).toMatch(/^INV-2027-\d{5}$/);
    invoiceId = inv.id;
  });

  it("records a partial payment with a receipt; rejects overpayment", async () => {
    const p = await acc.post("/api/fees/payments", { invoiceId, amount: 150, method: "BKASH", reference: "TX123" });
    expect(p.status).toBe(201);
    expect(p.body.receipt).toMatchObject({
      amount: 150,
      method: "BKASH",
      student: { id: f.student1.id, className: "Class 9", roll: 1 },
      invoice: { paid: 150, due: 250, status: "PARTIAL" },
    });
    expect(p.body.receipt.receiptNo).toMatch(/^RCP-2027-\d{5}$/);
    const over = await acc.post("/api/fees/payments", { invoiceId, amount: 251, method: "CASH" });
    expect(over.status).toBe(400);
    expect(over.body).toMatchObject({ error: "overpayment", due: 250 });
    expect((await acc.post("/api/fees/payments", { invoiceId, amount: -5, method: "CASH" })).status).toBe(400);
    expect((await hm.post("/api/fees/payments", { invoiceId, amount: 10, method: "CASH" })).status).toBe(403);
    expect((await as("student1").post("/api/fees/payments", { invoiceId, amount: 10, method: "CASH" })).status).toBe(403);

    const rc = await as("student1").get(`/api/fees/receipts/${p.body.receipt.receiptNo}`);
    expect(rc.status).toBe(200);
    expect((await as("student2").get(`/api/fees/receipts/${p.body.receipt.receiptNo}`)).status).toBe(403);
    expect((await as("guardian1").get(`/api/fees/receipts/${p.body.receipt.receiptNo}`)).status).toBe(200);
  });

  it("waiver: accountant requests, only headmaster approves, due drops", async () => {
    const w = await acc.post("/api/fees/waivers", { invoiceId, amount: 100, reason: "Sibling discount" });
    expect(w.status).toBe(201);
    expect(w.body.waiver.status).toBe("PENDING");
    expect((await acc.post("/api/fees/waivers", { invoiceId, amount: 999, reason: "too much" })).body.error).toBe("exceeds_due");
    // pending waiver does not change dues
    expect((await acc.get(`/api/fees/invoices/${invoiceId}`)).body.invoice.due).toBe(250);
    expect((await acc.post(`/api/fees/waivers/${w.body.waiver.id}/approve`)).status).toBe(403);
    const ok = await hm.post(`/api/fees/waivers/${w.body.waiver.id}/approve`, { note: "ok" });
    expect(ok.status).toBe(200);
    expect(ok.body.waiver.status).toBe("APPROVED");
    expect((await hm.post(`/api/fees/waivers/${w.body.waiver.id}/reject`)).status).toBe(409);
    const inv = (await acc.get(`/api/fees/invoices/${invoiceId}`)).body.invoice;
    expect(inv).toMatchObject({ paid: 150, waived: 100, due: 150, status: "PARTIAL" });
    expect(inv.payments).toHaveLength(1);
    expect(inv.waivers).toHaveLength(1);
    const pending = await hm.get("/api/fees/waivers?status=APPROVED");
    expect(pending.body.items.some((x: { id: string }) => x.id === w.body.waiver.id)).toBe(true);
  });

  it("paying the rest marks the invoice PAID", async () => {
    const p = await acc.post("/api/fees/payments", { invoiceId, amount: 150, method: "CASH" });
    expect(p.body.receipt.invoice).toMatchObject({ due: 0, status: "PAID" });
    expect((await acc.post("/api/fees/payments", { invoiceId, amount: 1, method: "CASH" })).body.error).toBe("overpayment");
  });

  it("cancel: only invoices without payments", async () => {
    expect((await acc.post(`/api/fees/invoices/${invoiceId}/cancel`, { reason: "x" })).body.error).toBe("has_payments");
    const other = await acc.post("/api/fees/invoices", {
      studentId: f.student2.id,
      title: `TEST manual ${Date.now()}`,
      dueOn: "2027-03-01",
      items: [{ description: "Library fine", amount: 50 }],
    });
    expect(other.status).toBe(201);
    expect(other.body.invoice).toMatchObject({ amount: 50, due: 50 });
    const before = (await acc.get(`/api/fees/students/${f.student2.id}`)).body.totals.due;
    expect((await acc.post(`/api/fees/invoices/${other.body.invoice.id}/cancel`, { reason: "issued by mistake" })).status).toBe(200);
    const after = (await acc.get(`/api/fees/students/${f.student2.id}`)).body.totals.due;
    expect(before - after).toBe(50);
    expect((await acc.get(`/api/fees/invoices/${other.body.invoice.id}`)).body.invoice.status).toBe("CANCELLED");
  });
});

describe("dues, statements and the accounts dashboard", () => {
  it("dues list shows students who owe", async () => {
    const r = await acc.get(`/api/fees/dues?sectionId=${f.nineA.id}`);
    expect(r.status).toBe(200);
    const s2 = r.body.items.find((x: { studentId: string }) => x.studentId === f.student2.id);
    expect(s2.due).toBeGreaterThan(0);
    expect(r.body.totalDue).toBeGreaterThan(0);
    expect((await as("teacher1").get("/api/fees/dues")).status).toBe(403);
  });

  it("student sees own statement; cannot see a classmate's", async () => {
    const me = await as("student2").get("/api/fees/me");
    expect(me.status).toBe(200);
    expect(me.body.studentId).toBe(f.student2.id);
    expect(me.body.totals.due).toBe(me.body.invoices.reduce((a: number, i: { due: number }) => a + i.due, 0));
    expect((await as("student2").get(`/api/fees/students/${f.student1.id}`)).status).toBe(403);
    expect((await as("guardian1").get(`/api/fees/students/${f.student1.id}`)).status).toBe(200);
    expect((await as("teacher1").get(`/api/fees/students/${f.student1.id}`)).status).toBe(403);
    expect((await as("guardian1").get("/api/fees/me")).status).toBe(403);
  });

  it("accounts summary and dashboard totals add up", async () => {
    const s = await acc.get("/api/fees/summary");
    expect(s.status).toBe(200);
    expect(s.body.outstanding).toBe(s.body.invoiced - s.body.collected - s.body.waived);
    expect(s.body.studentsWithDues).toBeGreaterThanOrEqual(1);
    const d = await acc.get("/api/dashboard/accounts");
    expect(d.body).toMatchObject({ outstanding: s.body.outstanding, students: expect.any(Number) });
    expect((await as("student1").get("/api/fees/summary")).status).toBe(403);
  });
});
