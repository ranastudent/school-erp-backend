// Step 1 — answers for anyone (website visitors and signed-in users alike).
// Built from the live public data in the ERP database, never from stale copies.
import { prisma } from "../lib/db.js";
import { currentYear, institutionId } from "../lib/http.js";
import { dhakaNow } from "./nlu.js";
import { fmt } from "./format.js";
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

export function inquiryHandover(ctx: Pick<Ctx, "lang">, message: string, why: string): Answer {
  const { t } = fmt(ctx.lang);
  return answer(
    `${why} ${t("আপনার প্রশ্নটি অফিসে পাঠিয়ে দিন, একজন শিক্ষক বা অফিস সহকারী আপনার ফোনে যোগাযোগ করবেন।", "Send your question to the office and a teacher or office assistant will call you.")}`,
    {
      handover: true,
      cards: [{ type: "inquiry_form", prefill: { subject: t("ওয়েবসাইট থেকে প্রশ্ন", "Question from the website"), message: message.slice(0, 1000) } }],
    },
  );
}

export const PUBLIC_SUGGESTIONS = {
  bn: ["ভর্তির তথ্য", "মাসিক বেতন কত?", "পরবর্তী ছুটি কবে?", "সাম্প্রতিক নোটিশ", "যোগাযোগের ঠিকানা"],
  en: ["Admission info", "What is the monthly fee?", "When is the next holiday?", "Latest notices", "Contact address"],
};

const schoolName = (i: { name: string; nameBn: string | null } | null, en: boolean, fallback: string) =>
  (en ? i?.name : (i?.nameBn ?? i?.name)) ?? fallback;

export const publicHandlers: Partial<Record<Topic, (ctx: Ctx) => Promise<Answer>>> = {
  async greeting(ctx) {
    const { t, en } = fmt(ctx.lang);
    const i = await institution();
    const name = schoolName(i, en, t("বিদ্যালয়", "the school"));
    return answer(
      t(
        `আসসালামু আলাইকুম! আমি ${name}-এর সহায়ক। ভর্তি, বেতন, ছুটি, পরীক্ষা, নোটিশ বা যোগাযোগ — যেকোনো বিষয়ে জিজ্ঞেস করুন।`,
        `Hello! I'm the ${name} assistant. Ask me anything about admission, fees, holidays, exams, notices or how to reach us.`,
      ),
      { suggestions: PUBLIC_SUGGESTIONS[ctx.lang] },
    );
  },

  async thanks(ctx) {
    return answer(fmt(ctx.lang).t("আপনাকেও ধন্যবাদ! আর কিছু জানতে চাইলে লিখুন।", "You're welcome! Write again if you need anything else."));
  },

  async human(ctx) {
    return inquiryHandover(ctx, ctx.message, fmt(ctx.lang).t("ঠিক আছে।", "Sure."));
  },

  async admission(ctx) {
    const { t, n, date, money } = fmt(ctx.lang);
    const iid = await institutionId();
    const rows = await prisma.admissionInfo.findMany({ where: { institutionId: iid, isOpen: true }, orderBy: { createdAt: "desc" }, take: 3 });
    if (!rows.length)
      return answer(t("এই মুহূর্তে ভর্তি চলছে না। নতুন ভর্তি বিজ্ঞপ্তি প্রকাশ হলে নোটিশে জানানো হবে।", "Admission is not open right now. A notice will be posted when it opens."), {
        suggestions: t("সাম্প্রতিক নোটিশ|যোগাযোগের ঠিকানা", "Latest notices|Contact address").split("|"),
      });
    const cards: Card[] = rows.map((a) => ({
      type: "table",
      title: a.title,
      rows: [
        [t("সেশন", "Session"), n(a.session)],
        [t("শ্রেণি", "Classes"), a.classes],
        [t("আবেদন ফি", "Application fee"), money(a.applicationFee)],
        ...(a.seats ? ([[t("আসন", "Seats"), n(a.seats)]] as [string, string][]) : []),
        ...(a.opensOn || a.closesOn
          ? ([[t("সময়", "When"), `${a.opensOn ? date(a.opensOn) : "—"} ${t("থেকে", "to")} ${a.closesOn ? date(a.closesOn) : "—"}`]] as [string, string][])
          : []),
        ...(a.requirements ? ([[t("প্রয়োজনীয় কাগজ", "Documents"), a.requirements]] as [string, string][]) : []),
        ...(a.contactPhone ? ([[t("যোগাযোগ", "Contact"), a.contactPhone]] as [string, string][]) : []),
      ],
    }));
    const a = rows[0];
    return answer(`${a.description} ${t("আবেদন ফি", "Application fee:")} ${money(a.applicationFee)}${t("।", ".")}`, {
      cards,
      sources: rows.map((r) => ({ label: r.title })),
      suggestions: t("মাসিক বেতন কত?|যোগাযোগের ঠিকানা", "What is the monthly fee?|Contact address").split("|"),
    });
  },

  async fees(ctx) {
    const { t, n, money } = fmt(ctx.lang);
    const year = await currentYear();
    const rows = await prisma.feeStructure.findMany({
      where: { academicYearId: year.id, feeHead: { isActive: true } },
      include: { feeHead: true, schoolClass: true },
      orderBy: [{ schoolClass: { level: "asc" } }, { feeHead: { code: "asc" } }],
    });
    if (!rows.length) return inquiryHandover(ctx, t("বেতন ও ফি জানতে চাই", "I'd like to know the fees"), t("এ বছরের ফি এখনো প্রকাশ করা হয়নি।", "This year's fees are not published yet."));
    const byClass = new Map<string, string[]>();
    for (const r of rows) byClass.set(r.schoolClass.name, [...(byClass.get(r.schoolClass.name) ?? []), `${r.feeHead.name} ${money(r.amount)}`]);
    return answer(t(`${n(year.name)} শিক্ষাবর্ষের শ্রেণিভিত্তিক ফি নিচে দেওয়া হলো।`, `Fees by class for the ${year.name} academic year:`), {
      cards: [{ type: "table", title: t(`ফি কাঠামো ${n(year.name)}`, `Fee structure ${year.name}`), rows: [...byClass].map(([c, v]) => [c, v.join(", ")]) }],
      sources: [{ label: t(`ফি কাঠামো ${year.name}`, `Fee structure ${year.name}`) }],
      suggestions: [t("ভর্তির তথ্য", "Admission info")],
    });
  },

  async holidays(ctx) {
    const { t, range } = fmt(ctx.lang);
    const year = await currentYear();
    const rows = await prisma.calendarEvent.findMany({
      where: { academicYearId: year.id, isPublic: true, type: "HOLIDAY", endsOn: { gte: todayStart() } },
      orderBy: { startsOn: "asc" },
      take: 6,
    });
    if (!rows.length) return answer(t("ক্যালেন্ডারে সামনে আর কোনো ছুটি নেই।", "There are no more holidays on the calendar."));
    return answer(t(`সামনের ছুটি: ${rows[0].title}, ${range(rows[0].startsOn, rows[0].endsOn)}।`, `Next holiday: ${rows[0].title}, ${range(rows[0].startsOn, rows[0].endsOn)}.`), {
      cards: [{ type: "list", title: t("আসন্ন ছুটি", "Upcoming holidays"), items: rows.map((r) => `${range(r.startsOn, r.endsOn)} — ${r.title}`) }],
      sources: [{ label: t(`একাডেমিক ক্যালেন্ডার ${year.name}`, `Academic calendar ${year.name}`) }],
    });
  },

  async calendar(ctx) {
    const { t, n, range } = fmt(ctx.lang);
    const year = await currentYear();
    const rows = await prisma.calendarEvent.findMany({
      where: { academicYearId: year.id, isPublic: true, endsOn: { gte: todayStart() } },
      orderBy: { startsOn: "asc" },
      take: 8,
    });
    if (!rows.length) return answer(t("ক্যালেন্ডারে সামনে কোনো কর্মসূচি নেই।", "Nothing else is on the calendar."));
    return answer(t(`${n(year.name)} শিক্ষাবর্ষের সামনের কর্মসূচি:`, `Coming up in the ${year.name} academic year:`), {
      cards: [{ type: "list", title: t("একাডেমিক ক্যালেন্ডার", "Academic calendar"), items: rows.map((r) => `${range(r.startsOn, r.endsOn)} — ${r.title}`) }],
      sources: [{ label: t(`একাডেমিক ক্যালেন্ডার ${year.name}`, `Academic calendar ${year.name}`) }],
    });
  },

  async exams(ctx) {
    const { t, range } = fmt(ctx.lang);
    const year = await currentYear();
    const rows = await prisma.calendarEvent.findMany({
      where: { academicYearId: year.id, isPublic: true, type: "EXAM", endsOn: { gte: todayStart() } },
      orderBy: { startsOn: "asc" },
    });
    if (!rows.length) return answer(t("ক্যালেন্ডারে সামনে কোনো পরীক্ষা নেই।", "There are no upcoming exams on the calendar."));
    return answer(t(`পরবর্তী পরীক্ষা: ${rows[0].title}, ${range(rows[0].startsOn, rows[0].endsOn)}।`, `Next exam: ${rows[0].title}, ${range(rows[0].startsOn, rows[0].endsOn)}.`), {
      cards: [{ type: "list", title: t("পরীক্ষার সময়", "Exam dates"), items: rows.map((r) => `${range(r.startsOn, r.endsOn)} — ${r.title}`) }],
      sources: [{ label: t(`একাডেমিক ক্যালেন্ডার ${year.name}`, `Academic calendar ${year.name}`) }],
    });
  },

  async notices(ctx) {
    const { t, date } = fmt(ctx.lang);
    const now = new Date();
    const rows = await prisma.notice.findMany({
      where: { institutionId: await institutionId(), isPublic: true, publishedAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      orderBy: [{ pinned: "desc" }, { publishedAt: "desc" }],
      take: 5,
    });
    if (!rows.length) return answer(t("এখন কোনো নোটিশ নেই।", "There are no notices right now."));
    return answer(`${t("সাম্প্রতিক নোটিশ", "Latest notice")}: ${rows[0].title} — ${rows[0].body}`, {
      cards: [{ type: "list", title: t("নোটিশ বোর্ড", "Notice board"), items: rows.map((x) => `${date(x.publishedAt)} — ${x.title}`) }],
      sources: rows.map((x) => ({ label: x.title })),
    });
  },

  async contact(ctx) {
    const { t, en } = fmt(ctx.lang);
    const i = await institution();
    const rows: [string, string][] = [];
    if (i?.address) rows.push([t("ঠিকানা", "Address"), i.address]);
    if (i?.phone) rows.push([t("ফোন", "Phone"), i.phone]);
    if (i?.email) rows.push([t("ইমেইল", "Email"), i.email]);
    if (i?.website) rows.push([t("ওয়েবসাইট", "Website"), i.website]);
    if (!rows.length) return inquiryHandover(ctx, t("যোগাযোগের তথ্য চাই", "I need the contact details"), t("যোগাযোগের তথ্য এখনো দেওয়া হয়নি।", "Contact details are not added yet."));
    return answer(`${schoolName(i, en, "")}: ${rows.map((r) => `${r[0]} ${r[1]}`).join(", ")}${t("।", ".")}`, {
      cards: [{ type: "table", title: t("যোগাযোগ", "Contact"), rows }],
      sources: [{ label: t("প্রতিষ্ঠানের তথ্য", "School details") }],
    });
  },

  async about(ctx) {
    const { t, n, en } = fmt(ctx.lang);
    const i = await institution();
    const parts = [
      en ? (i?.about ?? i?.aboutBn) : (i?.aboutBn ?? i?.about),
      i?.establishedYear ? t(`প্রতিষ্ঠাকাল ${n(i.establishedYear)}।`, `Founded in ${i.establishedYear}.`) : null,
      i?.mission ? `${t("লক্ষ্য", "Mission")}: ${i.mission}` : null,
      i?.eiin ? `EIIN: ${n(i.eiin)}` : null,
    ].filter(Boolean);
    if (!parts.length) return inquiryHandover(ctx, t("বিদ্যালয় সম্পর্কে জানতে চাই", "I'd like to know about the school"), t("এ বিষয়ে তথ্য এখনো দেওয়া হয়নি।", "This information is not added yet."));
    return answer(parts.join(" "), { sources: [{ label: t("প্রতিষ্ঠানের পরিচিতি", "About the school") }] });
  },

  async teachers(ctx) {
    const { t, n } = fmt(ctx.lang);
    const ts = await prisma.teacher.findMany({
      where: { showOnWebsite: true, user: { institutionId: await institutionId(), isActive: true } },
      include: { user: { select: { name: true } } },
      orderBy: { joinedOn: "asc" },
    });
    return answer(t(`আমাদের ${n(ts.length)} জন শিক্ষক ওয়েবসাইটে আছেন।`, `${ts.length} of our teachers are listed on the website.`), {
      cards: [{ type: "list", title: t("শিক্ষকবৃন্দ", "Teachers"), items: ts.map((x) => `${x.user.name} — ${x.designation}, ${x.qualification}`) }],
      sources: [{ label: t("শিক্ষক তালিকা", "Teacher list") }],
    });
  },

  async classes(ctx) {
    const { t, n } = fmt(ctx.lang);
    const cs = await prisma.schoolClass.findMany({
      where: { institutionId: await institutionId() },
      include: { sections: { orderBy: { name: "asc" } } },
      orderBy: { level: "asc" },
    });
    return answer(t(`বিদ্যালয়ে ${n(cs.length)}টি শ্রেণি আছে।`, `The school has ${cs.length} classes.`), {
      cards: [{ type: "list", title: t("শ্রেণি ও শাখা", "Classes and sections"), items: cs.map((c) => `${c.name}: ${t("শাখা", "sections")} ${c.sections.map((x) => x.name).join(", ")}`) }],
    });
  },

  async result(ctx) {
    const { t, n } = fmt(ctx.lang);
    const rows = await prisma.resultSummary.findMany({ where: { institutionId: await institutionId() }, orderBy: [{ year: "desc" }], take: 5 });
    if (!rows.length) return answer(t("আগের ফলাফলের তথ্য এখনো দেওয়া হয়নি।", "Past results are not added yet."));
    const pr = (r: (typeof rows)[number]) => (r.appeared ? Math.round((r.passed / r.appeared) * 1000) / 10 : 0);
    const r0 = rows[0];
    return answer(
      t(
        `${n(r0.year)} সালের ${r0.examName}-এ ${n(r0.appeared)} জনের মধ্যে ${n(r0.passed)} জন পাস করেছে (পাসের হার ${n(pr(r0))}%), জিপিএ-৫ পেয়েছে ${n(r0.gpa5)} জন।`,
        `In the ${r0.year} ${r0.examName}, ${r0.passed} of ${r0.appeared} students passed (pass rate ${pr(r0)}%) and ${r0.gpa5} got GPA-5.`,
      ),
      {
        cards: [
          {
            type: "table",
            title: t("আগের ফলাফল", "Past results"),
            rows: rows.map((r) => [`${n(r.year)} ${r.examName}`, t(`পাস ${n(pr(r))}%, জিপিএ-৫ ${n(r.gpa5)}`, `Pass ${pr(r)}%, GPA-5: ${r.gpa5}`)]),
          },
        ],
        sources: [{ label: t("ফলাফল সারাংশ", "Results summary") }],
      },
    );
  },

  async gallery(ctx) {
    const { t, n } = fmt(ctx.lang);
    const c = await prisma.galleryItem.count({ where: { institutionId: await institutionId() } });
    return answer(t(`গ্যালারিতে ${n(c)}টি ছবি আছে। ওয়েবসাইটের গ্যালারি পাতায় দেখতে পারবেন।`, `The gallery has ${c} photos — see the gallery page on the website.`));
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
