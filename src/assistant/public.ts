// Step 1 — answers for anyone (website visitors and signed-in users alike).
// Built from the live public data in the ERP database, never from stale copies.
import { prisma } from "../lib/db.js";
import { currentYear, institutionId } from "../lib/http.js";
import { dhakaNow } from "./nlu.js";
import { bn, bnDate, bnRange, taka } from "./format.js";
import type { Passage } from "./gemini.js";
import type { Card, Ctx, Reply, Topic } from "./types.js";

export type Answer = Omit<Reply, "engine" | "topic"> & { topic?: Topic };

export const answer = (text: string, extra: Partial<Answer> = {}): Answer => ({
  text,
  handover: false,
  cards: [],
  sources: [],
  suggestions: [],
  ...extra,
});

const todayStart = () => {
  const d = dhakaNow().toISOString().slice(0, 10);
  return new Date(`${d}T00:00:00.000Z`);
};

async function institution() {
  return prisma.institution.findFirst({ orderBy: { createdAt: "asc" } });
}

export function inquiryHandover(message: string, why: string): Answer {
  return answer(`${why} আপনার প্রশ্নটি অফিসে পাঠিয়ে দিন, একজন শিক্ষক বা অফিস সহকারী আপনার ফোনে যোগাযোগ করবেন।`, {
    handover: true,
    cards: [{ type: "inquiry_form", prefill: { subject: "ওয়েবসাইট থেকে প্রশ্ন", message: message.slice(0, 1000) } }],
  });
}

export const PUBLIC_SUGGESTIONS = ["ভর্তির তথ্য", "মাসিক বেতন কত?", "পরবর্তী ছুটি কবে?", "সাম্প্রতিক নোটিশ", "যোগাযোগের ঠিকানা"];

export const publicHandlers: Partial<Record<Topic, (ctx: Ctx) => Promise<Answer>>> = {
  async greeting() {
    const i = await institution();
    return answer(`আসসালামু আলাইকুম! আমি ${i?.nameBn ?? i?.name ?? "বিদ্যালয়"}-এর সহায়ক। ভর্তি, বেতন, ছুটি, পরীক্ষা, নোটিশ বা যোগাযোগ — যেকোনো বিষয়ে জিজ্ঞেস করুন।`, {
      suggestions: PUBLIC_SUGGESTIONS,
    });
  },

  async thanks() {
    return answer("আপনাকেও ধন্যবাদ! আর কিছু জানতে চাইলে লিখুন।");
  },

  async human(ctx) {
    return inquiryHandover(ctx.message, "ঠিক আছে।");
  },

  async admission() {
    const iid = await institutionId();
    const rows = await prisma.admissionInfo.findMany({ where: { institutionId: iid, isOpen: true }, orderBy: { createdAt: "desc" }, take: 3 });
    if (!rows.length) return answer("এই মুহূর্তে ভর্তি চলছে না। নতুন ভর্তি বিজ্ঞপ্তি প্রকাশ হলে নোটিশে জানানো হবে।", { suggestions: ["সাম্প্রতিক নোটিশ", "যোগাযোগের ঠিকানা"] });
    const cards: Card[] = rows.map((a) => ({
      type: "table",
      title: a.title,
      rows: [
        ["সেশন", bn(a.session)],
        ["শ্রেণি", a.classes],
        ["আবেদন ফি", taka(a.applicationFee)],
        ...(a.seats ? ([["আসন", bn(a.seats)]] as [string, string][]) : []),
        ...(a.opensOn || a.closesOn ? ([["সময়", `${a.opensOn ? bnDate(a.opensOn) : "—"} থেকে ${a.closesOn ? bnDate(a.closesOn) : "—"}`]] as [string, string][]) : []),
        ...(a.requirements ? ([["প্রয়োজনীয় কাগজ", a.requirements]] as [string, string][]) : []),
        ...(a.contactPhone ? ([["যোগাযোগ", a.contactPhone]] as [string, string][]) : []),
      ],
    }));
    const a = rows[0];
    return answer(`${a.description} আবেদন ফি ${taka(a.applicationFee)}।`, {
      cards,
      sources: rows.map((r) => ({ label: r.title })),
      suggestions: ["মাসিক বেতন কত?", "যোগাযোগের ঠিকানা"],
    });
  },

  async fees() {
    const year = await currentYear();
    const rows = await prisma.feeStructure.findMany({
      where: { academicYearId: year.id, feeHead: { isActive: true } },
      include: { feeHead: true, schoolClass: true },
      orderBy: [{ schoolClass: { level: "asc" } }, { feeHead: { code: "asc" } }],
    });
    if (!rows.length) return inquiryHandover("বেতন ও ফি জানতে চাই", "এ বছরের ফি এখনো প্রকাশ করা হয়নি।");
    const byClass = new Map<string, string[]>();
    for (const r of rows) byClass.set(r.schoolClass.name, [...(byClass.get(r.schoolClass.name) ?? []), `${r.feeHead.name} ${taka(r.amount)}`]);
    return answer(`${bn(year.name)} শিক্ষাবর্ষের শ্রেণিভিত্তিক ফি নিচে দেওয়া হলো।`, {
      cards: [{ type: "table", title: `ফি কাঠামো ${bn(year.name)}`, rows: [...byClass].map(([c, v]) => [c, v.join(", ")]) }],
      sources: [{ label: `ফি কাঠামো ${year.name}` }],
      suggestions: ["ভর্তির তথ্য"],
    });
  },

  async holidays() {
    const year = await currentYear();
    const rows = await prisma.calendarEvent.findMany({
      where: { academicYearId: year.id, isPublic: true, type: "HOLIDAY", endsOn: { gte: todayStart() } },
      orderBy: { startsOn: "asc" },
      take: 6,
    });
    if (!rows.length) return answer("ক্যালেন্ডারে সামনে আর কোনো ছুটি নেই।");
    return answer(`সামনের ছুটি: ${rows[0].title}, ${bnRange(rows[0].startsOn, rows[0].endsOn)}।`, {
      cards: [{ type: "list", title: "আসন্ন ছুটি", items: rows.map((r) => `${bnRange(r.startsOn, r.endsOn)} — ${r.title}`) }],
      sources: [{ label: `একাডেমিক ক্যালেন্ডার ${year.name}` }],
    });
  },

  async calendar() {
    const year = await currentYear();
    const rows = await prisma.calendarEvent.findMany({
      where: { academicYearId: year.id, isPublic: true, endsOn: { gte: todayStart() } },
      orderBy: { startsOn: "asc" },
      take: 8,
    });
    if (!rows.length) return answer("ক্যালেন্ডারে সামনে কোনো কর্মসূচি নেই।");
    return answer(`${bn(year.name)} শিক্ষাবর্ষের সামনের কর্মসূচি:`, {
      cards: [{ type: "list", title: "একাডেমিক ক্যালেন্ডার", items: rows.map((r) => `${bnRange(r.startsOn, r.endsOn)} — ${r.title}`) }],
      sources: [{ label: `একাডেমিক ক্যালেন্ডার ${year.name}` }],
    });
  },

  async exams() {
    const year = await currentYear();
    const rows = await prisma.calendarEvent.findMany({
      where: { academicYearId: year.id, isPublic: true, type: "EXAM", endsOn: { gte: todayStart() } },
      orderBy: { startsOn: "asc" },
    });
    if (!rows.length) return answer("ক্যালেন্ডারে সামনে কোনো পরীক্ষা নেই।");
    return answer(`পরবর্তী পরীক্ষা: ${rows[0].title}, ${bnRange(rows[0].startsOn, rows[0].endsOn)}।`, {
      cards: [{ type: "list", title: "পরীক্ষার সময়", items: rows.map((r) => `${bnRange(r.startsOn, r.endsOn)} — ${r.title}`) }],
      sources: [{ label: `একাডেমিক ক্যালেন্ডার ${year.name}` }],
    });
  },

  async notices() {
    const now = new Date();
    const rows = await prisma.notice.findMany({
      where: { institutionId: await institutionId(), isPublic: true, publishedAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      orderBy: [{ pinned: "desc" }, { publishedAt: "desc" }],
      take: 5,
    });
    if (!rows.length) return answer("এখন কোনো নোটিশ নেই।");
    return answer(`সাম্প্রতিক নোটিশ: ${rows[0].title} — ${rows[0].body}`, {
      cards: [{ type: "list", title: "নোটিশ বোর্ড", items: rows.map((n) => `${bnDate(n.publishedAt)} — ${n.title}`) }],
      sources: rows.map((n) => ({ label: n.title })),
    });
  },

  async contact() {
    const i = await institution();
    const rows: [string, string][] = [];
    if (i?.address) rows.push(["ঠিকানা", i.address]);
    if (i?.phone) rows.push(["ফোন", i.phone]);
    if (i?.email) rows.push(["ইমেইল", i.email]);
    if (i?.website) rows.push(["ওয়েবসাইট", i.website]);
    if (!rows.length) return inquiryHandover("যোগাযোগের তথ্য চাই", "যোগাযোগের তথ্য এখনো দেওয়া হয়নি।");
    return answer(`${i?.nameBn ?? i?.name}: ${rows.map((r) => `${r[0]} ${r[1]}`).join(", ")}।`, {
      cards: [{ type: "table", title: "যোগাযোগ", rows }],
      sources: [{ label: "প্রতিষ্ঠানের তথ্য" }],
    });
  },

  async about() {
    const i = await institution();
    const parts = [
      i?.aboutBn ?? i?.about,
      i?.establishedYear ? `প্রতিষ্ঠাকাল ${bn(i.establishedYear)}।` : null,
      i?.mission ? `লক্ষ্য: ${i.mission}` : null,
      i?.eiin ? `EIIN: ${bn(i.eiin)}` : null,
    ].filter(Boolean);
    if (!parts.length) return inquiryHandover("বিদ্যালয় সম্পর্কে জানতে চাই", "এ বিষয়ে তথ্য এখনো দেওয়া হয়নি।");
    return answer(parts.join(" "), { sources: [{ label: "প্রতিষ্ঠানের পরিচিতি" }] });
  },

  async teachers() {
    const ts = await prisma.teacher.findMany({
      where: { showOnWebsite: true, user: { institutionId: await institutionId(), isActive: true } },
      include: { user: { select: { name: true } } },
      orderBy: { joinedOn: "asc" },
    });
    return answer(`আমাদের ${bn(ts.length)} জন শিক্ষক ওয়েবসাইটে আছেন।`, {
      cards: [{ type: "list", title: "শিক্ষকবৃন্দ", items: ts.map((t) => `${t.user.name} — ${t.designation}, ${t.qualification}`) }],
      sources: [{ label: "শিক্ষক তালিকা" }],
    });
  },

  async classes() {
    const cs = await prisma.schoolClass.findMany({
      where: { institutionId: await institutionId() },
      include: { sections: { orderBy: { name: "asc" } } },
      orderBy: { level: "asc" },
    });
    return answer(`বিদ্যালয়ে ${bn(cs.length)}টি শ্রেণি আছে।`, {
      cards: [{ type: "list", title: "শ্রেণি ও শাখা", items: cs.map((c) => `${c.name}: শাখা ${c.sections.map((s) => s.name).join(", ")}`) }],
    });
  },

  async result() {
    const rows = await prisma.resultSummary.findMany({ where: { institutionId: await institutionId() }, orderBy: [{ year: "desc" }], take: 5 });
    if (!rows.length) return answer("আগের ফলাফলের তথ্য এখনো দেওয়া হয়নি।");
    const pr = (r: (typeof rows)[number]) => (r.appeared ? Math.round((r.passed / r.appeared) * 1000) / 10 : 0);
    const r0 = rows[0];
    return answer(`${bn(r0.year)} সালের ${r0.examName}-এ ${bn(r0.appeared)} জনের মধ্যে ${bn(r0.passed)} জন পাস করেছে (পাসের হার ${bn(pr(r0))}%), জিপিএ-৫ পেয়েছে ${bn(r0.gpa5)} জন।`, {
      cards: [{ type: "table", title: "আগের ফলাফল", rows: rows.map((r) => [`${bn(r.year)} ${r.examName}`, `পাস ${bn(pr(r))}%, জিপিএ-৫ ${bn(r.gpa5)}`]) }],
      sources: [{ label: "ফলাফল সারাংশ" }],
    });
  },

  async gallery() {
    const n = await prisma.galleryItem.count({ where: { institutionId: await institutionId() } });
    return answer(`গ্যালারিতে ${bn(n)}টি ছবি আছে। ওয়েবসাইটের গ্যালারি পাতায় দেখতে পারবেন।`);
  },
};

/** Public text the AI may quote from for free-form questions. */
export async function publicPassages(): Promise<Passage[]> {
  const iid = await institutionId();
  const [i, admissions, notices, events, results] = await Promise.all([
    institution(),
    prisma.admissionInfo.findMany({ where: { institutionId: iid, isOpen: true } }),
    prisma.notice.findMany({ where: { institutionId: iid, isPublic: true, publishedAt: { lte: new Date() } }, orderBy: { publishedAt: "desc" }, take: 10 }),
    prisma.calendarEvent.findMany({ where: { isPublic: true, endsOn: { gte: todayStart() } }, orderBy: { startsOn: "asc" }, take: 15 }),
    prisma.resultSummary.findMany({ where: { institutionId: iid }, orderBy: { year: "desc" }, take: 5 }),
  ]);
  const out: Passage[] = [];
  if (i) {
    out.push({
      id: "P1",
      title: "প্রতিষ্ঠানের পরিচিতি",
      text: [i.nameBn, i.name, i.aboutBn, i.about, i.mission, i.vision, i.headMessage, i.address, i.phone, i.email, i.establishedYear ? `প্রতিষ্ঠাকাল ${i.establishedYear}` : null]
        .filter(Boolean)
        .join("\n"),
    });
  }
  admissions.forEach((a, k) =>
    out.push({
      id: `A${k + 1}`,
      title: a.title,
      text: `${a.description}\nশ্রেণি: ${a.classes}\nআবেদন ফি: ${a.applicationFee} টাকা\n${a.requirements ?? ""}\n${a.contactPhone ?? ""}`,
    }),
  );
  notices.forEach((n, k) => out.push({ id: `N${k + 1}`, title: n.title, text: `${n.title}\n${n.body}` }));
  if (events.length)
    out.push({ id: "C1", title: "একাডেমিক ক্যালেন্ডার", text: events.map((e) => `${e.startsOn.toISOString().slice(0, 10)} থেকে ${e.endsOn.toISOString().slice(0, 10)}: ${e.title}`).join("\n") });
  if (results.length)
    out.push({ id: "R1", title: "ফলাফল সারাংশ", text: results.map((r) => `${r.year} ${r.examName}: পরীক্ষার্থী ${r.appeared}, পাস ${r.passed}, জিপিএ-৫ ${r.gpa5}`).join("\n") });
  return out;
}

export const PUBLIC_TOPIC_ABOUT: Partial<Record<Topic, string>> = {
  greeting: "hello / salam",
  thanks: "thank you",
  human: "wants a person / office / complaint",
  admission: "admission, seats, application fee, documents",
  fees: "monthly tuition and fee amounts per class",
  holidays: "holidays, days the school is closed",
  calendar: "academic calendar, events",
  exams: "exam dates and schedule",
  result: "results, pass rate, GPA",
  notices: "notices, announcements",
  contact: "address, phone, email",
  about: "about the school, history, mission, EIIN",
  teachers: "list of teachers",
  classes: "which classes and sections exist",
  gallery: "photo gallery",
};
