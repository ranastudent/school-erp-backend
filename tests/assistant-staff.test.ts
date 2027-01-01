// Step 3: teacher, accountant, headmaster/admin assistant and the ticket inbox.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";
import { fixtures } from "./fixtures.js";

let f: Awaited<ReturnType<typeof fixtures>>;
const ids: string[] = [];
beforeAll(async () => {
  f = await fixtures();
});
afterAll(async () => {
  await prisma.supportTicket.deleteMany({ where: { OR: [{ id: { in: ids } }, { message: { startsWith: "TEST" } }] } });
  await prisma.$disconnect();
});

const ask = async (user: string, message: string) => {
  const r = await as(user).post("/api/assistant/chat", { message });
  expect(r.status).toBe(200);
  return r.body.reply;
};

describe("teacher assistant", () => {
  it("own schedule for a weekday, attendance and marks to do", async () => {
    const r = await ask("teacher1", "রবিবার আমার ক্লাস");
    expect(r.topic).toBe("routine");
    if (!r.text.includes("ছুটির দিন") && !r.text.includes("কোনো ক্লাস নেই")) expect(r.cards[0].title).toContain("রবিবার");
    const a = await ask("teacher1", "কোন হাজিরা বাকি?");
    expect(a.topic).toBe("attendance");
    const m = await ask("teacher1", "কোন নম্বর বাকি?");
    expect(m.topic).toBe("marks");
  });

  it("class teacher sees own approvals; a non-class-teacher is told so", async () => {
    expect((await ask("teacher1", "ক্লাস টিচার কে?")).text).toContain("Class 9-A");
    expect((await ask("teacher1", "কী অনুমোদন বাকি?")).topic).toBe("approvals");
    const t2 = await ask("teacher2", "কী অনুমোদন বাকি?");
    if (!(await prisma.section.count({ where: { classTeacherId: f.teacher2.id } }))) expect(t2.text).toContain("শ্রেণি শিক্ষক নন");
  });

  it("teacher gets a self leave form (no studentId)", async () => {
    const r = await ask("teacher1", "ছুটির আবেদন করতে চাই");
    expect(r.cards[0].type).toBe("leave_form");
    expect(r.cards[0].prefill.studentId).toBeUndefined();
  });

  it("teacher never gets school-wide money figures", async () => {
    const r = await ask("teacher1", "আজকের আদায় কত?");
    expect(r.topic).not.toBe("collection");
    expect(r.text).not.toMatch(/আদায় .*টাকা/);
  });
});

describe("accounts and leadership assistant", () => {
  it("accountant: collection, dues overview, pending waivers", async () => {
    const c = await ask("accountant", "আজকের আদায়");
    expect(c).toMatchObject({ topic: "collection" });
    expect(c.text).toMatch(/আজ আদায় .*টাকা/);
    const d = await ask("accountant", "মোট বকেয়া");
    expect(d.topic).toBe("dues");
    expect(d.text).toContain("জন শিক্ষার্থীর বকেয়া আছে");
    expect(d.cards[0].rows.some((r: string[]) => r[0].includes("ফারিহা ইসলাম"))).toBe(true);
    expect((await ask("accountant", "অপেক্ষমাণ মওকুফ")).topic).toMatch(/approvals|waivers/);
  });

  it("headmaster: approvals, today's attendance, inquiries, tickets", async () => {
    const a = await ask("headmaster", "কী অনুমোদন বাকি?");
    expect(a.topic).toBe("approvals");
    expect(a.text).toMatch(/অনুমোদন বাকি|কোনো অনুমোদন বাকি নেই/);
    expect((await ask("headmaster", "আজকের হাজিরা")).topic).toBe("attendance");
    expect((await ask("admin", "নতুন জিজ্ঞাসা")).topic).toBe("inquiries");
    expect((await ask("headmaster", "খোলা প্রশ্ন")).topic).toBe("tickets");
  });

  it("students cannot reach staff topics", async () => {
    const r = await ask("student1", "আজকের আদায় কত হলো?");
    expect(r.topic).not.toBe("collection");
  });
});

describe("ticket inbox", () => {
  it("class teacher, headmaster and accountant see the right tickets, and can reply/close", async () => {
    const acad = await as("guardian1").post("/api/assistant/tickets", { message: "TEST বাড়ির কাজ কম দেওয়া যায়?", studentId: f.student1.id, category: "ACADEMIC" });
    const fee = await as("guardian1").post("/api/assistant/tickets", { message: "TEST কিস্তিতে বেতন দেওয়া যায়?", studentId: f.student2.id, category: "FEES" });
    ids.push(acad.body.ticket.id, fee.body.ticket.id);

    const inbox = async (u: string) => (await as(u).get("/api/assistant/tickets?status=OPEN")).body.items.map((x: { id: string }) => x.id);
    const t1 = await inbox("teacher1"); // class teacher of 9-A
    expect(t1).toEqual(expect.arrayContaining([acad.body.ticket.id, fee.body.ticket.id]));
    expect(await inbox("accountant")).toContain(fee.body.ticket.id);
    expect(await inbox("accountant")).not.toContain(acad.body.ticket.id);
    expect(await inbox("headmaster")).toEqual(expect.arrayContaining([acad.body.ticket.id, fee.body.ticket.id]));
    const hm = (await as("headmaster").get("/api/assistant/tickets")).body.items.find((x: { id: string }) => x.id === acad.body.ticket.id);
    expect(hm).toMatchObject({ askedBy: { name: "আবুল কালাম", role: "GUARDIAN" } });
    expect(hm.student).toContain("তানভীর আহমেদ");

    // accountant cannot answer an academic ticket
    expect((await as("accountant").post(`/api/assistant/tickets/${acad.body.ticket.id}/reply`, { reply: "x y" })).status).toBe(404);
    const rep = await as("teacher1").post(`/api/assistant/tickets/${acad.body.ticket.id}/reply`, { reply: "ঠিক আছে, দেখছি।" });
    expect(rep.status).toBe(200);
    expect(rep.body.ticket).toMatchObject({ status: "ANSWERED", reply: "ঠিক আছে, দেখছি।" });
    expect(await prisma.auditLog.count({ where: { action: "assistant.ticket.reply", entityId: acad.body.ticket.id } })).toBe(1);

    const mine = (await as("guardian1").get("/api/assistant/tickets/mine")).body.items.find((x: { id: string }) => x.id === acad.body.ticket.id);
    expect(mine.reply).toBe("ঠিক আছে, দেখছি।");

    expect((await as("accountant").post(`/api/assistant/tickets/${fee.body.ticket.id}/close`)).status).toBe(200);
    expect((await as("accountant").post(`/api/assistant/tickets/${fee.body.ticket.id}/reply`, { reply: "দেরিতে উত্তর" })).status).toBe(409);
    expect((await ask("teacher1", "অপেক্ষমাণ প্রশ্ন")).topic).toBe("tickets");
  });

  it("guardian ticket without a child picked still reaches the shared class teacher", async () => {
    const t = await as("guardian1").post("/api/assistant/tickets", { message: "TEST দুই সন্তানের বিষয়ে প্রশ্ন" });
    expect(t.status).toBe(201);
    ids.push(t.body.ticket.id);
    expect(t.body.ticket.studentId).toBeNull();
    expect((await as("teacher1").get("/api/assistant/tickets?status=OPEN")).body.items.map((x: { id: string }) => x.id)).toContain(t.body.ticket.id);
  });

  it("students, guardians and non-class teachers have no inbox; no token is 401; bad body is 400", async () => {
    expect((await as("student1").get("/api/assistant/tickets")).status).toBe(403);
    expect((await as("guardian1").get("/api/assistant/tickets")).status).toBe(403);
    if (!(await prisma.section.count({ where: { classTeacherId: f.teacher2.id } }))) expect((await as("teacher2").get("/api/assistant/tickets")).status).toBe(403);
    expect((await as(null).get("/api/assistant/tickets")).status).toBe(401);
    const t = await as("student1").post("/api/assistant/tickets", { message: "TEST খাতা কোথায়?" });
    ids.push(t.body.ticket.id);
    expect((await as("headmaster").post(`/api/assistant/tickets/${t.body.ticket.id}/reply`, {})).status).toBe(400);
    expect((await as("student1").post(`/api/assistant/tickets/${t.body.ticket.id}/reply`, { reply: "নিজেই উত্তর" })).status).toBe(403);
  });

  it("usage report is for headmaster/admin only and has no message text", async () => {
    const r = await as("headmaster").get("/api/assistant/usage");
    expect(r.status).toBe(200);
    expect(r.body.total).toBeGreaterThan(0);
    expect(JSON.stringify(r.body)).not.toContain("বকেয়া কত");
    expect((await as("teacher1").get("/api/assistant/usage")).status).toBe(403);
    expect((await as(null).get("/api/assistant/usage")).status).toBe(401);
  });
});
