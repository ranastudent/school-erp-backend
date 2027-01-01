// Step 2: student & guardian assistant, tickets, dues lock, privacy.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";
import { fixtures } from "./fixtures.js";

let f: Awaited<ReturnType<typeof fixtures>>;
beforeAll(async () => {
  f = await fixtures();
});
afterAll(async () => {
  await prisma.supportTicket.deleteMany({ where: { message: { startsWith: "TEST" } } });
  await prisma.$disconnect();
});
afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  vi.unstubAllGlobals();
});

const ask = async (user: string, message: string, extra: object = {}) => {
  const r = await as(user).post("/api/assistant/chat", { message, ...extra });
  expect(r.status).toBe(200);
  return r.body.reply;
};

describe("student assistant", () => {
  it("dues: paid student has none, the other sees the live amount", async () => {
    const s1 = await ask("student1", "আমার বকেয়া কত?");
    expect(s1).toMatchObject({ topic: "dues", handover: false });
    expect(s1.text).toContain("কোনো বকেয়া নেই");
    const s2 = await ask("student2", "amar bokeya koto");
    expect(s2.text).toContain("৯৫০ টাকা");
    expect(s2.cards[0].rows[0][0]).toContain("January 2027 tuition");
  });

  it("result respects the dues lock and never leaks marks", async () => {
    const locked = await ask("student2", "আমার রেজাল্ট কী?");
    expect(locked.text).toContain("বকেয়া থাকায় ফলাফল এখন বন্ধ");
    expect(locked.text).not.toContain("জিপিএ");
    expect(locked.cards).toHaveLength(0);
    const open = await ask("student1", "half yearly result");
    expect(open.text).toMatch(/জিপিএ .*গ্রেড/);
    expect(open.cards[0].rows).toHaveLength(4);
  });

  it("admit card explains the lock", async () => {
    expect((await ask("student2", "প্রবেশপত্র পাবো?")).text).toContain("প্রবেশপত্র এখন বন্ধ");
    expect((await ask("student1", "admit card")).text).toContain("প্রবেশপত্র পাওয়া যাবে");
  });

  it("routine for a named day, attendance, class teacher, exams", async () => {
    const r = await ask("student1", "শনিবারের রুটিন");
    expect(r.topic).toBe("routine");
    if (!r.text.includes("ছুটির দিন")) expect(r.cards[0].rows).toHaveLength(4);
    expect((await ask("student1", "আমার হাজিরা কেমন")).topic).toBe("attendance");
    expect((await ask("student1", "ক্লাস টিচার কে?")).text).toContain("রফিকুল ইসলাম");
    expect((await ask("student1", "পরীক্ষা কবে")).cards[0].items[0]).toContain("Half Yearly 2027");
  });

  it("leave: shows a form, never submits by itself", async () => {
    const before = await prisma.leaveApplication.count();
    const r = await ask("student1", "আগামীকাল ছুটির আবেদন করতে চাই");
    expect(r.topic).toBe("leave_apply");
    expect(r.cards[0].type).toBe("leave_form");
    expect(r.cards[0].prefill.fromDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await prisma.leaveApplication.count()).toBe(before);
  });

  it("public topics still work when signed in", async () => {
    expect((await ask("student1", "ভর্তির তথ্য")).topic).toBe("admission");
  });
});

describe("guardian assistant", () => {
  it("answers for all own children, or the selected one", async () => {
    const all = await ask("guardian1", "বকেয়া কত?");
    expect(all.text).toContain("তানভীর আহমেদ");
    expect(all.text).toContain("ফারিহা ইসলাম");
    const one = await ask("guardian1", "বকেয়া কত?", { studentId: f.student2.id });
    expect(one.text).not.toContain("তানভীর");
    expect(one.text).toContain("৯৫০ টাকা");
    const byName = await ask("guardian1", "তানভীরের বকেয়া আছে?");
    expect(byName.text).not.toContain("ফারিহা");
  });

  it("a foreign studentId is ignored: only own children are ever shown", async () => {
    const outsider = await prisma.student.create({
      data: {
        studentNo: `TSTA${Date.now()}`,
        user: { create: { username: `tsta${Date.now()}`, name: "বাইরের ছাত্র", role: "STUDENT", passwordHash: "x", institutionId: (await prisma.institution.findFirstOrThrow()).id } },
      },
    });
    const r = await ask("guardian1", "বকেয়া কত?", { studentId: outsider.id });
    expect(r.text).not.toContain("বাইরের ছাত্র");
    await prisma.user.delete({ where: { id: outsider.userId } });
  });

  it("leave for two children asks which one first", async () => {
    expect((await ask("guardian1", "ছুটির আবেদন করতে চাই")).cards).toHaveLength(0);
    const r = await ask("guardian1", "ছুটির আবেদন করতে চাই", { studentId: f.student1.id });
    expect(r.cards[0].prefill.studentId).toBe(f.student1.id);
  });

  it("guardian sees the lock for the child with dues", async () => {
    const r = await ask("guardian1", "রেজাল্ট দেখাও");
    expect(r.text).toContain("ফারিহা ইসলাম: ৯৫০ টাকা বকেয়া থাকায় ফলাফল এখন বন্ধ");
    expect(r.text).toMatch(/তানভীর আহমেদ: .*জিপিএ/);
  });
});

describe("tickets (handover to a person)", () => {
  it("unknown question offers a ticket; the ticket is stored with the child", async () => {
    const r = await ask("guardian1", "ইউনিফর্মের মাপ নিয়ে প্রশ্ন আছে", { studentId: f.student2.id });
    expect(r).toMatchObject({ topic: "unknown", handover: true });
    expect(r.cards[0]).toMatchObject({ type: "ticket_form", prefill: { studentId: f.student2.id } });

    const t = await as("guardian1").post("/api/assistant/tickets", { message: "TEST ড্রেসের মাপ", studentId: f.student2.id, category: "GENERAL" });
    expect(t.status).toBe(201);
    const row = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t.body.ticket.id } });
    expect(row).toMatchObject({ studentId: f.student2.id, sectionId: f.nineA.id, status: "OPEN", role: "GUARDIAN" });
    const mine = await as("guardian1").get("/api/assistant/tickets/mine");
    expect(mine.body.items.some((x: { id: string }) => x.id === t.body.ticket.id)).toBe(true);
    expect((await as("student1").get("/api/assistant/tickets/mine")).body.items.some((x: { id: string }) => x.id === t.body.ticket.id)).toBe(false);
  });

  it("student ticket is tied to self; foreign child is forbidden; no token is 401", async () => {
    const t = await as("student1").post("/api/assistant/tickets", { message: "TEST বই কোথায় পাবো", studentId: f.student2.id });
    expect(t.status).toBe(201);
    expect(t.body.ticket.studentId).toBe(f.student1.id);
    const outsider = await prisma.student.create({
      data: {
        studentNo: `TSTB${Date.now()}`,
        user: { create: { username: `tstb${Date.now()}`, name: "x", role: "STUDENT", passwordHash: "x", institutionId: (await prisma.institution.findFirstOrThrow()).id } },
      },
    });
    expect((await as("guardian1").post("/api/assistant/tickets", { message: "TEST x", studentId: outsider.id })).status).toBe(403);
    await prisma.user.delete({ where: { id: outsider.userId } });
    expect((await as(null).post("/api/assistant/tickets", { message: "TEST x" })).status).toBe(401);
    expect((await as(null).post("/api/assistant/chat", { message: "বকেয়া" })).status).toBe(401);
  });
});

describe("privacy with Gemini on", () => {
  it("personal records are never sent to the AI", async () => {
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: { body: string }) => {
        bodies.push(init.body);
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: "choose_topic", args: { topic: "dues" } } }] } }] }), {
          status: 200,
        });
      }),
    );
    process.env.GEMINI_API_KEY = "test-key";
    const r = await ask("guardian1", "বকেয়া কত?");
    expect(r).toMatchObject({ engine: "gemini", topic: "dues" });
    expect(r.text).toContain("৯৫০");
    const sent = bodies.join(" ");
    expect(sent).not.toMatch(/950|৯৫০|তানভীর|ফারিহা|S2027/);
  });
});
