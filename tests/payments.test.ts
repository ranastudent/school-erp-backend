// Online payment through SSLCommerz, with the gateway calls faked.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { prisma } from "../src/lib/db.js";
import { DEMO_PASSWORD } from "../src/lib/demo.js";
import { gateway, methodFromCardType } from "../src/lib/sslcommerz.js";
import { DEMO_REVERT_MS, revertDemoPayments } from "../src/routes/payments.js";
import { app, as, tokenFor } from "./helpers.js";
import { fixtures } from "./fixtures.js";

let f: Awaited<ReturnType<typeof fixtures>>;
let invoiceId = "";
const student1 = as("student1");

async function cleanup() {
  const invs = await prisma.invoice.findMany({ where: { title: { startsWith: "TEST online" } }, select: { id: true } });
  const ids = invs.map((i) => i.id);
  await prisma.onlinePayment.deleteMany({ where: { invoiceId: { in: ids } } });
  await prisma.payment.deleteMany({ where: { invoiceId: { in: ids } } });
  await prisma.invoiceItem.deleteMany({ where: { invoiceId: { in: ids } } });
  await prisma.invoice.deleteMany({ where: { id: { in: ids } } });
}

async function makeInvoice(studentId: string, title: string, amount = 1500) {
  const year = await prisma.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: `TEST-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      studentId,
      academicYearId: year.id,
      title,
      amount,
      dueOn: new Date("2027-02-10"),
      items: { create: [{ description: "Tuition", amount }] },
    },
  });
  return inv.id;
}

const fakeSession = () => vi.spyOn(gateway, "createSession").mockResolvedValue({ url: "https://sandbox.sslcommerz.com/EasyCheckOut/testcde" });
const fakeValid = (over: Partial<Awaited<ReturnType<typeof gateway.validate>>> = {}) =>
  vi.spyOn(gateway, "validate").mockImplementation(async (valId) => ({
    status: "VALID",
    tran_id: lastTran,
    val_id: valId,
    amount: "1500.00",
    currency: "BDT",
    card_type: "BKASH-BKash",
    bank_tran_id: "BT123",
    ...over,
  }));
let lastTran = "";

beforeAll(async () => {
  process.env.SSLCZ_STORE_ID = "teststore";
  process.env.SSLCZ_STORE_PASSWORD = "test-store-password";
  process.env.FRONTEND_URL = "http://app.test";
  f = await fixtures();
  await cleanup();
  invoiceId = await makeInvoice(f.student1.id, "TEST online January");
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await cleanup();
  delete process.env.SSLCZ_STORE_ID;
  delete process.env.SSLCZ_STORE_PASSWORD;
  await prisma.$disconnect();
});

describe("starting a payment", () => {
  it("reports whether online payment is switched on", async () => {
    const r = await student1.get("/api/payments/online/config");
    expect(r.body).toMatchObject({ enabled: true, sandbox: true, gateway: "SSLCOMMERZ" });
  });

  it("only the student, their guardian — and only for real dues", async () => {
    fakeSession();
    expect((await as("accountant").post("/api/payments/online/init", { invoiceId })).status).toBe(403);
    expect((await as("student2").post("/api/payments/online/init", { invoiceId })).status).toBe(403);
    expect((await student1.post("/api/payments/online/init", { invoiceId, amount: 999999 })).body.error).toBe("overpayment");
    expect((await student1.post("/api/payments/online/init", { invoiceId, amount: 5 })).body.error).toBe("amount_too_small");
  });

  it("creates a gateway session and returns its page", async () => {
    const spy = fakeSession();
    const r = await student1.post("/api/payments/online/init", { invoiceId });
    expect(r.status).toBe(201);
    expect(r.body.url).toContain("sslcommerz.com");
    lastTran = r.body.tranId;
    expect(spy.mock.calls[0][0]).toMatchObject({ tranId: lastTran, amount: 1500 });
    const op = await prisma.onlinePayment.findUniqueOrThrow({ where: { tranId: lastTran } });
    expect(op).toMatchObject({ status: "INITIATED", amount: 1500, sandbox: true, isDemo: false });
  });
});

describe("the gateway's answer", () => {
  it("a forged success without a valid validation records nothing", async () => {
    fakeValid({ status: "INVALID_TRANSACTION" });
    const r = await request(app).post("/api/payments/sslcommerz/return/success").type("form").send({ tran_id: lastTran, val_id: "fake" });
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe(`http://app.test/dashboard/fees?tran=${lastTran}`);
    expect(await prisma.payment.count({ where: { invoiceId } })).toBe(0);
    expect((await prisma.onlinePayment.findUniqueOrThrow({ where: { tranId: lastTran } })).failReason).toBe("validation_failed");
  });

  it("a validated amount that differs is rejected", async () => {
    fakeValid({ amount: "10.00" });
    await request(app).post("/api/payments/sslcommerz/ipn").type("form").send({ tran_id: lastTran, val_id: "v1", status: "VALID" });
    expect(await prisma.payment.count({ where: { invoiceId } })).toBe(0);
  });

  it("success is recorded once, as a bKash receipt, and the invoice is paid", async () => {
    const v = fakeValid();
    const ret = await request(app).post("/api/payments/sslcommerz/return/success").type("form").send({ tran_id: lastTran, val_id: "v2", status: "VALID" });
    expect(ret.status).toBe(303);
    // the IPN arrives too: no second receipt
    await request(app).post("/api/payments/sslcommerz/ipn").type("form").send({ tran_id: lastTran, val_id: "v2", status: "VALID" });
    expect(v).toHaveBeenCalledTimes(1);
    const pays = await prisma.payment.findMany({ where: { invoiceId } });
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ amount: 1500, method: "BKASH", receivedById: null });

    const st = await student1.get(`/api/payments/online/${lastTran}`);
    expect(st.body.payment).toMatchObject({ status: "SUCCESS", method: "BKASH", invoice: { id: invoiceId } });
    expect(st.body.payment.receiptNo).toMatch(/^RCP-/);
    expect((await as("student2").get(`/api/payments/online/${lastTran}`)).status).toBe(403);

    const inv = (await student1.get("/api/fees/me")).body.invoices.find((i: { id: string }) => i.id === invoiceId);
    expect(inv).toMatchObject({ due: 0, status: "PAID" });
    expect((await student1.post("/api/payments/online/init", { invoiceId })).body.error).toBe("nothing_due");
  });

  it("cancel from the gateway marks the attempt cancelled", async () => {
    const inv2 = await makeInvoice(f.student1.id, "TEST online February", 800);
    fakeSession();
    const r = await student1.post("/api/payments/online/init", { invoiceId: inv2 });
    await request(app).post("/api/payments/sslcommerz/return/cancel").type("form").send({ tran_id: r.body.tranId });
    expect((await prisma.onlinePayment.findUniqueOrThrow({ where: { tranId: r.body.tranId } })).status).toBe("CANCELLED");
  });

  it("is off without store credentials", async () => {
    const id = process.env.SSLCZ_STORE_ID;
    delete process.env.SSLCZ_STORE_ID;
    expect((await student1.post("/api/payments/online/init", { invoiceId })).body.error).toBe("online_payment_disabled");
    process.env.SSLCZ_STORE_ID = id;
  });
});

describe("demo accounts", () => {
  it("may pay in the sandbox; the payment is undone after the demo window", async () => {
    const demoKid = await prisma.student.findFirstOrThrow({ where: { user: { username: "demo.student2" } } });
    const inv = await makeInvoice(demoKid.id, "TEST online demo", 1500);
    fakeSession();
    const tok = await tokenFor("demo.guardian", DEMO_PASSWORD);
    const r = await request(app).post("/api/payments/online/init").set("Authorization", `Bearer ${tok}`).send({ invoiceId: inv });
    expect(r.status).toBe(201);
    lastTran = r.body.tranId;
    fakeValid();
    await request(app).post("/api/payments/sslcommerz/ipn").type("form").send({ tran_id: lastTran, val_id: "v3", status: "VALID" });
    expect(await prisma.payment.count({ where: { invoiceId: inv } })).toBe(1);

    expect(await revertDemoPayments(new Date())).toBe(0); // too soon
    expect(await revertDemoPayments(new Date(Date.now() + DEMO_REVERT_MS + 1000))).toBe(1);
    expect(await prisma.payment.count({ where: { invoiceId: inv } })).toBe(0);
    expect((await prisma.onlinePayment.findUniqueOrThrow({ where: { tranId: lastTran } })).status).toBe("REVERTED");
  });
});

describe("card type → payment method", () => {
  it("maps common SSLCommerz card types", () => {
    expect(methodFromCardType("BKASH-BKash")).toBe("BKASH");
    expect(methodFromCardType("NAGAD-Nagad")).toBe("NAGAD");
    expect(methodFromCardType("VISA-Dutch Bangla")).toBe("CARD");
    expect(methodFromCardType("CITYBANKIB-City Bank")).toBe("BANK");
    expect(methodFromCardType(undefined)).toBe("OTHER");
  });
});
