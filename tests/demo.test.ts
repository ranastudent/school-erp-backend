// Public demo accounts: listed with a shared password, can look around, cannot break things.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { DEMO_PASSWORD } from "../src/lib/demo.js";
import { app, as, tokenFor } from "./helpers.js";

const demo = (username: string) => {
  const wrap = (m: "get" | "post" | "put") => async (path: string, body?: object) => {
    const r = request(app)[m](path).set("Authorization", `Bearer ${await tokenFor(username, DEMO_PASSWORD)}`);
    return body !== undefined ? r.send(body) : r;
  };
  return { get: wrap("get"), post: wrap("post"), put: wrap("put") };
};
const ask = async (username: string, message: string) => {
  const r = await demo(username).post("/api/assistant/chat", { message });
  expect(r.status).toBe(200);
  return r.body.reply;
};

afterAll(async () => {
  await prisma.supportTicket.deleteMany({ where: { message: { startsWith: "TEST" } } });
  await prisma.$disconnect();
});

describe("demo accounts", () => {
  it("are listed publicly with one shared password, one per role", async () => {
    const r = await request(app).get("/api/public/demo-accounts");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ enabled: true, password: DEMO_PASSWORD });
    expect(r.body.accounts.map((a: { role: string }) => a.role).sort()).toEqual(
      ["ACCOUNTANT", "GUARDIAN", "HEADMASTER", "STUDENT", "SUPER_ADMIN", "TEACHER"],
    );
    expect(JSON.stringify(r.body)).not.toMatch(/passwordHash|S20271/);
  });

  it("every listed account logs in with the shared password and is marked demo", async () => {
    const { body } = await request(app).get("/api/public/demo-accounts");
    for (const a of body.accounts) {
      const r = await request(app).post("/api/auth/login").send({ username: a.username, password: DEMO_PASSWORD });
      expect(r.status).toBe(200);
      expect(r.body.user).toMatchObject({ role: a.role, demo: true, mustChangePwd: false });
    }
    const real = await request(app).post("/api/auth/login").send({ username: "admin", password: DEMO_PASSWORD });
    expect(real.status).toBe(401); // the shared password opens demo accounts only
  });

  it("can read dashboards but cannot change the password or make blocked writes", async () => {
    expect((await demo("demo.admin").get("/api/dashboard/admin")).status).toBe(200);
    expect((await demo("demo.accountant").get("/api/fees/summary")).status).toBe(200);
    const blocked = [
      await demo("demo.student").post("/api/auth/change-password", { currentPassword: DEMO_PASSWORD, newPassword: "hijacked-123" }),
      await demo("demo.admin").put("/api/admin/institution", { name: "Hacked" }),
      await demo("demo.accountant").post("/api/fees/payments", { invoiceId: "x", amount: 1, method: "CASH" }),
      await demo("demo.headmaster").post("/api/notices", { title: "x", body: "y" }),
    ];
    for (const r of blocked) expect(r.body).toEqual({ error: "demo_read_only" });
    expect(blocked.every((r) => r.status === 403)).toBe(true);
    expect((await request(app).post("/api/auth/login").send({ username: "demo.student", password: DEMO_PASSWORD })).status).toBe(200);
  });

  it("real accounts are not affected by the demo guard", async () => {
    expect((await as("admin").put("/api/admin/institution", {})).body.error).not.toBe("demo_read_only");
  });

  it("demo world has data for every role in the assistant", async () => {
    expect((await ask("demo.student", "আমার বকেয়া কত?")).text).toContain("কোনো বকেয়া নেই");
    expect((await ask("demo.student", "রেজাল্ট")).text).toContain("জিপিএ");
    const g = await ask("demo.guardian", "রেজাল্ট দেখাও");
    expect(g.text).toContain("সুমাইয়া আক্তার");
    expect(g.text).toContain("বকেয়া থাকায় ফলাফল এখন বন্ধ");
    expect(g.text).toMatch(/রাহিম হাসান: .*জিপিএ/);
    expect((await ask("demo.teacher", "ক্লাস টিচার কে?")).text).toContain("Class 8-A");
    expect((await ask("demo.teacher", "কী অনুমোদন বাকি?")).cards[0].items.join()).toContain("ছুটি: সুমাইয়া আক্তার");
    expect((await ask("demo.accountant", "আজকের আদায়")).topic).toBe("collection");
    expect((await ask("demo.headmaster", "কী অনুমোদন বাকি?")).topic).toBe("approvals");
  });

  it("allowed writes: ticket, reply in own inbox, leave", async () => {
    const t = await demo("demo.guardian").post("/api/assistant/tickets", { message: "TEST ডেমো প্রশ্ন" });
    expect(t.status).toBe(201);
    const inbox = await demo("demo.teacher").get("/api/assistant/tickets?status=OPEN");
    expect(inbox.body.items.map((x: { id: string }) => x.id)).toContain(t.body.ticket.id);
    expect((await demo("demo.teacher").post(`/api/assistant/tickets/${t.body.ticket.id}/reply`, { reply: "ধন্যবাদ, জানানো হবে।" })).status).toBe(200);
    const leave = await demo("demo.student").post("/api/leaves", { type: "SICK", fromDate: "2027-03-10", toDate: "2027-03-10", reason: "TEST ডেমো" });
    expect(leave.status).toBe(201);
    await prisma.leaveApplication.delete({ where: { id: leave.body.leave.id } });
  });
});
