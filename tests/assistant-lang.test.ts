// The assistant answers in the reader's language: Bangla by default, English with lang "en".
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";
import { fixtures } from "./fixtures.js";

const BANGLA = /[\u0980-\u09FF]/;
beforeAll(async () => {
  await fixtures();
});
afterAll(async () => {
  await prisma.$disconnect();
});

const askAs = async (user: string | null, message: string, lang?: "bn" | "en") => {
  const path = user ? "/api/assistant/chat" : "/api/assistant/public/chat";
  const r = await as(user).post(path, { message, ...(lang ? { lang } : {}) });
  expect(r.status).toBe(200);
  return r.body.reply;
};

describe("assistant language", () => {
  it("public: Bangla by default, English on request (text, card titles, suggestions)", async () => {
    const bn = await askAs(null, "আসসালামু আলাইকুম");
    expect(bn.text).toMatch(BANGLA);
    const en = await askAs(null, "আসসালামু আলাইকুম", "en");
    expect(en.topic).toBe("greeting");
    expect(en.text).toContain("Hello! I'm the Adarsha High School assistant");
    expect(en.suggestions).toContain("Admission info");
    const fees = await askAs(null, "মাসিক বেতন কত?", "en");
    expect(fees.text).toContain("Fees by class");
    expect(fees.cards[0].title).toMatch(/^Fee structure/);
    expect(fees.cards[0].rows[0][1]).toContain("Tk ");
  });

  it("student: dues, result lock and handover in English, with Latin digits", async () => {
    const dues = await askAs("student2", "আমার বকেয়া কত?", "en");
    expect(dues.text).toContain("Total due Tk 950");
    expect(dues.cards[0].title).toBe("Unpaid invoices");
    const locked = await askAs("student2", "আমার রেজাল্ট কী?", "en");
    expect(locked.text).toContain("The result is locked because Tk 950 is due");
    const unknown = await askAs("student1", "zzqx blorf", "en");
    expect(unknown.handover).toBe(true);
    expect(unknown.text).toContain("I don't have the answer to this.");
    expect(unknown.cards[0].prefill.subject).toBe("Question through the assistant");
    expect(unknown.suggestions).toContain("Today's routine");
  });

  it("staff: headmaster approvals and accountant collection in English", async () => {
    const hm = await askAs("headmaster", "কী অনুমোদন বাকি?", "en");
    expect(hm.topic).toBe("approvals");
    expect(hm.text).toMatch(/^(Waiting for approval:|Nothing is waiting for approval\.)/);
    const acc = await askAs("accountant", "আজকের আদায়", "en");
    expect(acc.text).toMatch(/^Collected today Tk /);
    expect(acc.cards[0].rows[0][0]).toBe("Today");
    expect(acc.text).not.toMatch(BANGLA);
  });

  it("an unknown language is a bad request", async () => {
    expect((await as(null).post("/api/assistant/public/chat", { message: "hi", lang: "fr" })).status).toBe(400);
  });
});
