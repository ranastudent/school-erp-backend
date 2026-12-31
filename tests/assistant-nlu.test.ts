import { describe, expect, it } from "vitest";
import { classifyRules, maskPersonal, normalize, parseDay } from "../src/assistant/nlu.js";
import { verifyAnswer } from "../src/assistant/gemini.js";
import type { Topic } from "../src/assistant/types.js";

const PUBLIC: Topic[] = ["greeting", "thanks", "human", "admission", "fees", "holidays", "calendar", "exams", "result", "notices", "contact", "about", "teachers", "classes", "gallery"];

describe("rule-based understanding", () => {
  const cases: [string, Topic][] = [
    ["ভর্তির ফি কত?", "admission"],
    ["admission kobe shuru hobe", "admission"],
    ["class 9 er beton koto taka", "fees"],
    ["পরবর্তী ছুটি কবে?", "holidays"],
    ["স্কুল কি শুক্রবার বন্ধ?", "holidays"],
    ["half yearly exam kobe", "exams"],
    ["সাম্প্রতিক নোটিশ", "notices"],
    ["স্কুলের ফোন নম্বর দিন", "contact"],
    ["What is the address of the school?", "contact"],
    ["SSC result kemon", "result"],
    ["আসসালামু আলাইকুম", "greeting"],
    ["ধন্যবাদ", "thanks"],
    ["আমি অফিসে কথা বলতে চাই", "human"],
    ["রকেট কিভাবে বানায়", "unknown"],
  ];
  for (const [q, t] of cases) it(`${q} → ${t}`, () => expect(classifyRules(q, PUBLIC)).toBe(t));

  it("only returns allowed topics", () => {
    expect(classifyRules("আমার বকেয়া কত", PUBLIC)).toBe("unknown");
    expect(classifyRules("আমার বকেয়া কত", [...PUBLIC, "dues"])).toBe("dues");
    expect(classifyRules("ছুটির আবেদন করতে চাই", [...PUBLIC, "leave_apply"])).toBe("leave_apply");
    expect(classifyRules("আজ কোন ক্লাস আছে", [...PUBLIC, "routine"])).toBe("routine");
  });

  it("parses days", () => {
    expect(parseDay("আজ কী ক্লাস")?.kind).toBe("today");
    expect(parseDay("kalke ki class")?.kind).toBe("tomorrow");
    expect(parseDay("শনিবারের রুটিন")).toMatchObject({ kind: "weekday", dayOfWeek: 6 });
    expect(parseDay("রুটিন")).toBeNull();
  });

  it("normalizes Bangla digits and masks personal data", () => {
    expect(normalize("ফি ৫০০ টাকা?")).toBe("ফি 500 টাকা");
    const m = maskPersonal("আমার নম্বর 01711-123456, ইমেইল a.b@x.com, রোল 1234567");
    expect(m).not.toMatch(/01711|a\.b@x\.com|1234567/);
  });
});

describe("answer verification", () => {
  const passages = [{ id: "A1", title: "ভর্তি", text: "আবেদন ফি: 500 টাকা\n৬ষ্ঠ থেকে ৯ম শ্রেণিতে ভর্তি চলছে।" }];
  it("accepts a real quote", () => {
    expect(verifyAnswer("আবেদন ফি ৫০০ টাকা।", [{ passageId: "A1", quote: "আবেদন ফি: 500 টাকা" }], passages)).toBe(true);
  });
  it("rejects invented quotes, unknown passages and unproven numbers", () => {
    expect(verifyAnswer("ফি 500", [{ passageId: "A1", quote: "ফি 700 টাকা" }], passages)).toBe(false);
    expect(verifyAnswer("ফি 500", [{ passageId: "X", quote: "আবেদন ফি: 500 টাকা" }], passages)).toBe(false);
    expect(verifyAnswer("ফি 500, বেতন 1200", [{ passageId: "A1", quote: "আবেদন ফি: 500 টাকা" }], passages)).toBe(false);
    expect(verifyAnswer("ফি 500", [], passages)).toBe(false);
  });
});
