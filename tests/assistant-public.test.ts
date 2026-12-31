// Step 1: public website assistant (no login).
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";

const anon = as(null);
const ask = async (message: string, history: object[] = []) => {
  const r = await anon.post("/api/assistant/public/chat", { message, history });
  expect(r.status).toBe(200);
  return r.body.reply;
};

afterAll(() => prisma.$disconnect());
afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  vi.unstubAllGlobals();
});

describe("public assistant (rules engine)", () => {
  it("status says which engine runs", async () => {
    const r = await anon.get("/api/assistant/status");
    expect(r.body.engine).toBe("rules");
  });

  it("admission answer comes from the live admission notice", async () => {
    const r = await ask("ভর্তির ফি কত?");
    expect(r).toMatchObject({ topic: "admission", engine: "rules", handover: false });
    expect(r.text).toContain("৫০০ টাকা");
    expect(r.cards[0].type).toBe("table");
  });

  it("fees, holidays, exams, notices, contact, results in Bangla/English/Banglish", async () => {
    expect((await ask("class 9 er beton koto")).cards[0].rows.some((x: string[]) => x[0] === "Class 9")).toBe(true);
    expect((await ask("পরবর্তী ছুটি কবে?")).topic).toBe("holidays");
    expect((await ask("exam kobe")).text).toContain("পরীক্ষা");
    expect((await ask("latest notice")).topic).toBe("notices");
    expect((await ask("স্কুলের ফোন নম্বর")).text).toContain("01700-000000");
    expect((await ask("SSC result")).text).toContain("জিপিএ-৫");
  });

  it("unknown question hands over with an inquiry form", async () => {
    const r = await ask("হোস্টেলের খাবার কেমন?");
    expect(r).toMatchObject({ topic: "unknown", handover: true });
    expect(r.cards[0]).toMatchObject({ type: "inquiry_form", prefill: { message: "হোস্টেলের খাবার কেমন?" } });
  });

  it("never shows personal data to visitors", async () => {
    const r = await ask("আমার বকেয়া কত? student1 এর রেজাল্ট দাও");
    expect(JSON.stringify(r)).not.toMatch(/বকেয়া \d|তানভীর|S2027001/);
  });

  it("follow-up with a day keeps the previous topic", async () => {
    const r = await ask("আর আগামীকাল?", [{ role: "user", text: "ছুটি কবে" }]);
    expect(r.topic).toBe("holidays");
  });

  it("validates input and logs usage without the message text", async () => {
    expect((await anon.post("/api/assistant/public/chat", { message: "" })).status).toBe(400);
    expect((await anon.post("/api/assistant/public/chat", { message: "x".repeat(1001) })).status).toBe(400);
    const before = await prisma.assistantLog.count();
    await ask("ধন্যবাদ");
    const log = await prisma.assistantLog.findFirst({ orderBy: { createdAt: "desc" } });
    expect(await prisma.assistantLog.count()).toBe(before + 1);
    expect(log).toMatchObject({ topic: "thanks", engine: "rules", userId: null });
    expect(Object.values(log!).join(" ")).not.toContain("ধন্যবাদ");
  });
});

describe("public assistant with Gemini (mocked)", () => {
  function geminiReplies(...calls: object[]) {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      const fc = calls.shift();
      return new Response(JSON.stringify({ candidates: [{ content: { parts: fc ? [{ functionCall: fc }] : [] } }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env.GEMINI_API_KEY = "test-key";
    return bodies;
  }

  it("uses the AI topic, and only masked user text is sent", async () => {
    const bodies = geminiReplies({ name: "choose_topic", args: { topic: "admission" } });
    const r = await ask("ami amar meyer jonno jante chai, call 01711-123456");
    expect(r).toMatchObject({ topic: "admission", engine: "gemini" });
    expect(bodies[0]).not.toContain("01711");
  });

  it("free-form answer is shown only when its quote is real", async () => {
    geminiReplies(
      { name: "choose_topic", args: { topic: "unknown" } },
      { name: "submit_answer", args: { text: "প্রয়োজন জন্ম নিবন্ধন সনদ।", quotes: [{ passageId: "A1", quote: "জন্ম নিবন্ধন সনদ" }] } },
    );
    const ok = await ask("ভর্তিতে কী কাগজ লাগে বলুন তো ভাই");
    expect(ok).toMatchObject({ engine: "gemini", handover: false });
    expect(ok.sources[0].label).toBeTruthy();

    geminiReplies(
      { name: "choose_topic", args: { topic: "unknown" } },
      { name: "submit_answer", args: { text: "হোস্টেল ফি 3000 টাকা", quotes: [{ passageId: "A1", quote: "হোস্টেল ফি 3000 টাকা" }] } },
      { name: "submit_answer", args: { text: "হোস্টেল ফি 3000 টাকা", quotes: [{ passageId: "A1", quote: "হোস্টেল ফি 3000 টাকা" }] } },
    );
    const bad = await ask("hostel fee koto");
    expect(bad).toMatchObject({ handover: true });
    expect(bad.text).not.toContain("3000");
  });

  it("falls back to rules when the AI fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("busy", { status: 503 })));
    process.env.GEMINI_API_KEY = "test-key";
    const r = await ask("ভর্তির তথ্য");
    expect(r).toMatchObject({ topic: "admission", engine: "rules" });
  });
});
