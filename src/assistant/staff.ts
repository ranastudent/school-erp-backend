// Step 3 — teachers, accountant, headmaster and admin. Work summaries built by
// code from live data each role may already see in the ERP; nothing is sent to the AI.
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { currentYear } from "../lib/http.js";
import { teacherOf, todayDhaka } from "../lib/access.js";
import type { SessionPayload } from "../lib/session.js";
import { studentDues } from "../lib/fees.js";
import { accountsSummary } from "../routes/fees.js";
import { isHoliday } from "../routes/calendar.js";
import { bn, bnDate, bnRange, taka } from "./format.js";
import { dhakaNow, WEEKDAY_BN } from "./nlu.js";
import { answer, type Answer } from "./public.js";
import { personalHandlers } from "./personal.js";
import type { Handler, RoleModule } from "./engine.js";
import type { Ctx, Day, Topic } from "./types.js";

const sess = (ctx: Ctx) => ctx.session as SessionPayload;
const dayDate = (d: Day | null) => {
  const today = todayDhaka();
  if (!d || d.kind === "today") return today;
  const add = d.kind === "tomorrow" ? 1 : (d.dayOfWeek - today.getUTCDay() + 7) % 7;
  return new Date(today.getTime() + add * 86_400_000);
};
const secName = (s: { name: string; schoolClass: { name: string } }) => `${s.schoolClass.name}-${s.name}`;

/** Which support tickets a staff member may see and answer. null = none. */
export async function ticketScope(s: SessionPayload): Promise<Prisma.SupportTicketWhereInput | null> {
  if (s.role === "SUPER_ADMIN" || s.role === "HEADMASTER") return {};
  if (s.role === "ACCOUNTANT") return { category: "FEES" };
  if (s.role === "TEACHER") {
    const t = await teacherOf(s.uid);
    const own = await prisma.section.findMany({ where: { classTeacherId: t.id }, select: { id: true } });
    return own.length ? { sectionId: { in: own.map((x) => x.id) } } : null;
  }
  return null;
}

const inboxPath: Partial<Record<SessionPayload["role"], string>> = {
  SUPER_ADMIN: "/dashboard/admin/support",
  HEADMASTER: "/dashboard/headmaster/support",
  TEACHER: "/dashboard/teacher/support",
  ACCOUNTANT: "/dashboard/accounts/support",
};

async function openTickets(ctx: Ctx): Promise<Answer> {
  const s = sess(ctx);
  const scope = await ticketScope(s);
  if (!scope) return answer("আপনার কাছে আসা কোনো প্রশ্ন নেই (শ্রেণি শিক্ষকরা নিজের শাখার প্রশ্ন দেখেন)।");
  const rows = await prisma.supportTicket.findMany({ where: { ...scope, status: "OPEN" }, orderBy: { createdAt: "asc" }, take: 5 });
  const total = await prisma.supportTicket.count({ where: { ...scope, status: "OPEN" } });
  const link = inboxPath[s.role];
  if (!total) return answer("এখন উত্তরের অপেক্ষায় কোনো প্রশ্ন নেই।", { cards: link ? [{ type: "link", label: "সহায়তা ইনবক্স", href: link }] : [] });
  return answer(`উত্তরের অপেক্ষায় ${bn(total)}টি প্রশ্ন আছে। সবচেয়ে পুরোনোটি ${bnDate(rows[0].createdAt)}-এর।`, {
    cards: [
      { type: "list", title: "অপেক্ষমাণ প্রশ্ন", items: rows.map((t) => `${bnDate(t.createdAt)} — ${t.message.slice(0, 80)}`) },
      ...(link ? [{ type: "link" as const, label: "ইনবক্সে গিয়ে উত্তর দিন", href: link }] : []),
    ],
  });
}

// ---- teacher ----------------------------------------------------------------

const teacherHandlers: Partial<Record<Topic, Handler>> = {
  async routine(ctx) {
    const t = await teacherOf(sess(ctx).uid);
    const day = ctx.day ?? { kind: "today" as const, dayOfWeek: dhakaNow().getUTCDay(), label: "আজ" };
    const date = dayDate(day);
    if (await isHoliday(date)) return answer(`${day.label} (${bnDate(date)}) ছুটির দিন, ক্লাস নেই।`);
    const slots = await prisma.routineSlot.findMany({
      where: { teacherId: t.id, dayOfWeek: day.dayOfWeek },
      include: { subject: true, section: { include: { schoolClass: true } } },
      orderBy: [{ startTime: "asc" }],
    });
    if (!slots.length) return answer(`${day.label} (${WEEKDAY_BN[day.dayOfWeek]}) আপনার কোনো ক্লাস নেই।`);
    return answer(`${day.label} আপনার ${bn(slots.length)}টি ক্লাস; প্রথমটি ${bn(slots[0].startTime)}-এ ${secName(slots[0].section)}।`, {
      cards: [
        {
          type: "table",
          title: `আমার ক্লাস — ${WEEKDAY_BN[day.dayOfWeek]}`,
          rows: slots.map((x) => [`${bn(x.startTime)}–${bn(x.endTime)}`, `${secName(x.section)} · ${x.subject?.name ?? "—"}${x.room ? ` · কক্ষ ${x.room}` : ""}`] as [string, string]),
        },
      ],
      sources: [{ label: "ক্লাস রুটিন (লাইভ)" }],
      suggestions: ["আগামীকাল আমার ক্লাস", "কোন হাজিরা বাকি?"],
    });
  },

  async attendance(ctx) {
    const t = await teacherOf(sess(ctx).uid);
    const date = dayDate(ctx.day);
    if (await isHoliday(date)) return answer(`${bnDate(date)} ছুটির দিন, হাজিরা লাগবে না।`);
    const year = await currentYear();
    const sections = await prisma.section.findMany({
      where: { OR: [{ classTeacherId: t.id }, { subjects: { some: { teacherId: t.id } } }] },
      include: { schoolClass: true, _count: { select: { enrollments: { where: { academicYearId: year.id } } } } },
    });
    if (!sections.length) return answer("আপনাকে কোনো শাখা দেওয়া হয়নি।");
    const rows: [string, string][] = [];
    let pending = 0;
    for (const sec of sections) {
      const marked = await prisma.attendance.count({ where: { sectionId: sec.id, date } });
      const total = sec._count.enrollments;
      if (marked < total) pending++;
      rows.push([secName(sec), marked >= total ? "হাজিরা সম্পূর্ণ" : `${bn(total - marked)} জনের হাজিরা বাকি (${bn(marked)}/${bn(total)})`]);
    }
    return answer(pending ? `${bnDate(date)}: ${bn(pending)}টি শাখার হাজিরা বাকি।` : `${bnDate(date)}: আপনার সব শাখার হাজিরা নেওয়া হয়েছে।`, {
      cards: [{ type: "table", title: `হাজিরা — ${bnDate(date)}`, rows }],
    });
  },

  async marks(ctx) {
    const t = await teacherOf(sess(ctx).uid);
    const year = await currentYear();
    const links = await prisma.sectionSubject.findMany({ where: { teacherId: t.id }, include: { subject: true, section: { include: { schoolClass: true } } } });
    const open = await prisma.examSection.findMany({
      where: { status: "DRAFT", sectionId: { in: links.map((l) => l.sectionId) }, exam: { academicYearId: year.id } },
      include: { exam: true },
    });
    if (!open.length) return answer("এখন কোনো পরীক্ষার নম্বর দেওয়া বাকি নেই।");
    const rows: [string, string][] = [];
    for (const es of open) {
      const students = await prisma.enrollment.count({ where: { sectionId: es.sectionId, academicYearId: year.id } });
      for (const l of links.filter((x) => x.sectionId === es.sectionId)) {
        const entered = await prisma.mark.count({ where: { examId: es.examId, sectionId: es.sectionId, subjectId: l.subjectId, OR: [{ marks: { not: null } }, { absent: true }] } });
        if (entered < students) rows.push([`${es.exam.name} · ${secName(l.section)}`, `${l.subject.name}: ${bn(students - entered)} জনের নম্বর বাকি`]);
      }
    }
    if (!rows.length) return answer("আপনার সব বিষয়ের নম্বর দেওয়া হয়ে গেছে; শ্রেণি শিক্ষকের যাচাইয়ের অপেক্ষা।");
    return answer(`${bn(rows.length)}টি বিষয়ের নম্বর দেওয়া বাকি।`, { cards: [{ type: "table", title: "নম্বর বাকি", rows }] });
  },

  async approvals(ctx) {
    const t = await teacherOf(sess(ctx).uid);
    const own = await prisma.section.findMany({ where: { classTeacherId: t.id }, include: { schoolClass: true } });
    if (!own.length) return answer("আপনি কোনো শাখার শ্রেণি শিক্ষক নন, তাই আপনার অনুমোদনের কিছু নেই।");
    const ids = own.map((x) => x.id);
    const [leaves, verify] = await Promise.all([
      prisma.leaveApplication.findMany({ where: { status: "PENDING", sectionId: { in: ids } }, include: { student: { include: { user: { select: { name: true } } } } }, orderBy: { fromDate: "asc" } }),
      prisma.examSection.findMany({ where: { status: "DRAFT", sectionId: { in: ids } }, include: { exam: true, section: { include: { schoolClass: true } } } }),
    ]);
    const items = [
      ...leaves.map((l) => `ছুটি: ${l.student?.user.name ?? ""}, ${bnRange(l.fromDate, l.toDate)}`),
      ...verify.map((v) => `যাচাই বাকি: ${v.exam.name} — ${secName(v.section)}`),
    ];
    if (!items.length) return answer("আপনার শাখায় অনুমোদন বা যাচাইয়ের কিছু বাকি নেই।");
    return answer(`অপেক্ষমাণ: ${bn(leaves.length)}টি ছুটির আবেদন, ${bn(verify.length)}টি ফলাফল যাচাই।`, { cards: [{ type: "list", title: "আপনার অনুমোদন", items }] });
  },

  async class_teacher(ctx) {
    const t = await teacherOf(sess(ctx).uid);
    const own = await prisma.section.findMany({ where: { classTeacherId: t.id }, include: { schoolClass: true } });
    return answer(own.length ? `আপনি ${own.map(secName).join(", ")} শাখার শ্রেণি শিক্ষক।` : "আপনি কোনো শাখার শ্রেণি শিক্ষক নন।");
  },

  async leave_apply() {
    const d = dayDate({ kind: "tomorrow", dayOfWeek: 0, label: "" }).toISOString().slice(0, 10);
    return answer('ছুটির আবেদনের ফর্ম নিচে দেওয়া হলো। তারিখ ও কারণ দেখে "আবেদন জমা দিন" চাপুন — আমি নিজে কিছু জমা দিই না।', {
      cards: [{ type: "leave_form", prefill: { fromDate: d, toDate: d, reason: "" } }],
    });
  },
  leave_status: personalHandlers.leave_status,
  notices: personalHandlers.notices,
  tickets: openTickets,
  exams: personalHandlers.exams,
};

// ---- accounts (accountant, headmaster, admin) --------------------------------

async function collection(): Promise<Answer> {
  const a = await accountsSummary();
  return answer(`আজ আদায় ${taka(a.collectedToday)}, এ মাসে ${taka(a.collectedThisMonth)}। মোট বকেয়া ${taka(a.outstanding)}।`, {
    cards: [
      {
        type: "table",
        title: "আদায়ের হিসাব",
        rows: [
          ["আজ", taka(a.collectedToday)],
          ["এ মাসে", taka(a.collectedThisMonth)],
          ["মোট আদায়", `${taka(a.collected)} (${bn(a.paymentCount)}টি পেমেন্ট)`],
          ...a.byMethod.map((m) => [m.method, taka(m.amount)] as [string, string]),
        ],
      },
    ],
    sources: [{ label: "ফি হিসাব (লাইভ)" }],
  });
}

async function duesOverview(): Promise<Answer> {
  const a = await accountsSummary();
  const dues = await studentDues(null);
  const top = [...dues.entries()].filter(([, d]) => d.due > 0).sort((x, y) => y[1].due - x[1].due).slice(0, 5);
  const names = await prisma.student.findMany({ where: { id: { in: top.map(([id]) => id) } }, include: { user: { select: { name: true } } } });
  const nameOf = new Map(names.map((n) => [n.id, `${n.user.name} (${n.studentNo})`]));
  return answer(`মোট বকেয়া ${taka(a.outstanding)}; ${bn(a.studentsWithDues)} জন শিক্ষার্থীর বকেয়া আছে।`, {
    cards: top.length ? [{ type: "table", title: "সবচেয়ে বেশি বকেয়া", rows: top.map(([id, d]) => [nameOf.get(id) ?? id, taka(d.due)] as [string, string]) }] : [],
    sources: [{ label: "ফি হিসাব (লাইভ)" }],
  });
}

async function pendingWaivers(): Promise<Answer> {
  const rows = await prisma.waiver.findMany({ where: { status: "PENDING" }, include: { student: { include: { user: { select: { name: true } } } } }, orderBy: { createdAt: "asc" }, take: 10 });
  if (!rows.length) return answer("কোনো মওকুফ আবেদন অপেক্ষায় নেই।");
  const sum = rows.reduce((a, w) => a + w.amount, 0);
  return answer(`${bn(rows.length)}টি মওকুফ আবেদন প্রধান শিক্ষকের অনুমোদনের অপেক্ষায়, মোট ${taka(sum)}।`, {
    cards: [{ type: "table", title: "অপেক্ষমাণ মওকুফ", rows: rows.map((w) => [w.student.user.name, `${taka(w.amount)} — ${w.reason}`] as [string, string]) }],
  });
}

const accountantHandlers: Partial<Record<Topic, Handler>> = {
  collection,
  dues: duesOverview,
  waivers: pendingWaivers,
  approvals: pendingWaivers,
  tickets: openTickets,
  notices: personalHandlers.notices,
};

// ---- headmaster / admin -------------------------------------------------------

const leaderHandlers: Partial<Record<Topic, Handler>> = {
  async approvals() {
    const year = await currentYear();
    const [leaves, waivers, publish] = await Promise.all([
      prisma.leaveApplication.findMany({ where: { status: "PENDING" }, include: { applicant: { select: { name: true } } }, orderBy: { fromDate: "asc" } }),
      prisma.waiver.aggregate({ where: { status: "PENDING" }, _count: true, _sum: { amount: true } }),
      prisma.examSection.findMany({ where: { status: "VERIFIED", exam: { academicYearId: year.id } }, include: { exam: true, section: { include: { schoolClass: true } } } }),
    ]);
    const items = [
      ...leaves.map((l) => `ছুটি: ${l.applicant.name} (${l.applicantRole === "TEACHER" ? "শিক্ষক" : "শিক্ষার্থী"}), ${bnRange(l.fromDate, l.toDate)}`),
      ...(waivers._count ? [`মওকুফ: ${bn(waivers._count)}টি, মোট ${taka(waivers._sum.amount ?? 0)}`] : []),
      ...publish.map((p) => `ফলাফল প্রকাশের অপেক্ষায়: ${p.exam.name} — ${secName(p.section)}`),
    ];
    if (!items.length) return answer("এখন কোনো অনুমোদন বাকি নেই।");
    return answer(`অনুমোদন বাকি: ${bn(leaves.length)}টি ছুটি, ${bn(waivers._count)}টি মওকুফ, ${bn(publish.length)}টি ফলাফল প্রকাশ।`, {
      cards: [{ type: "list", title: "অনুমোদনের অপেক্ষায়", items }],
    });
  },

  async attendance(ctx) {
    const date = dayDate(ctx.day);
    if (await isHoliday(date)) return answer(`${bnDate(date)} ছুটির দিন।`);
    const year = await currentYear();
    const sections = await prisma.section.findMany({
      where: { enrollments: { some: { academicYearId: year.id } } },
      include: { schoolClass: true, _count: { select: { enrollments: { where: { academicYearId: year.id } } } } },
    });
    const grouped = await prisma.attendance.groupBy({ by: ["sectionId", "status"], where: { date }, _count: true });
    let present = 0;
    let marked = 0;
    const rows: [string, string][] = [];
    for (const sec of sections) {
      const g = grouped.filter((x) => x.sectionId === sec.id);
      const m = g.reduce((a, x) => a + x._count, 0);
      const p = g.filter((x) => x.status === "PRESENT" || x.status === "LATE").reduce((a, x) => a + x._count, 0);
      marked += m;
      present += p;
      rows.push([secName(sec), m ? `উপস্থিত ${bn(p)}/${bn(m)}${m < sec._count.enrollments ? ` (${bn(sec._count.enrollments - m)} জন বাকি)` : ""}` : "হাজিরা নেওয়া হয়নি"]);
    }
    const notDone = rows.filter((r) => r[1] === "হাজিরা নেওয়া হয়নি").length;
    return answer(
      `${bnDate(date)}: ${marked ? `উপস্থিতি ${bn(Math.round((present / marked) * 100))}% (${bn(present)}/${bn(marked)})` : "এখনো কোনো হাজিরা নেওয়া হয়নি"}${notDone ? `; ${bn(notDone)}টি শাখার হাজিরা বাকি` : ""}।`,
      { cards: [{ type: "table", title: `হাজিরা — ${bnDate(date)}`, rows }] },
    );
  },

  async inquiries() {
    const rows = await prisma.inquiry.findMany({ where: { status: "NEW" }, orderBy: { createdAt: "desc" }, take: 5 });
    const total = await prisma.inquiry.count({ where: { status: "NEW" } });
    if (!total) return answer("ওয়েবসাইট থেকে নতুন কোনো জিজ্ঞাসা নেই।");
    return answer(`ওয়েবসাইট থেকে ${bn(total)}টি নতুন জিজ্ঞাসা আছে।`, {
      cards: [{ type: "list", title: "নতুন জিজ্ঞাসা", items: rows.map((q) => `${bnDate(q.createdAt)} — ${q.name}: ${q.subject}`) }],
    });
  },

  collection,
  dues: duesOverview,
  waivers: pendingWaivers,
  tickets: openTickets,
  notices: personalHandlers.notices,
  leave_status: personalHandlers.leave_status,
};

const STAFF_ABOUT: Partial<Record<Topic, string>> = {
  routine: "my teaching schedule today or on a day",
  attendance: "attendance to take / today's attendance overview",
  marks: "exam marks I still have to enter",
  approvals: "things waiting for my approval or verification",
  class_teacher: "which section I am class teacher of",
  leave_apply: "I want to apply for leave",
  leave_status: "status of my leave applications",
  tickets: "questions from students/guardians waiting for an answer",
  collection: "fee collection today / this month",
  dues: "outstanding dues overview",
  waivers: "pending fee waivers",
  inquiries: "new inquiries from the website",
  notices: "notices for me",
};

const staffModule = (handlers: Partial<Record<Topic, Handler>>, suggestions: string[]): RoleModule => ({
  handlers,
  about: STAFF_ABOUT,
  // Staff have nobody above the ERP to hand over to: say what the assistant can do.
  handover: () =>
    answer("এই প্রশ্নের উত্তর আমি ERP-র তথ্য থেকে দিতে পারছি না। আমি ক্লাস, হাজিরা, নম্বর, অনুমোদন, আদায়, বকেয়া, ছুটি ও অপেক্ষমাণ প্রশ্নের হিসাব দিতে পারি।", {
      handover: true,
      suggestions,
    }),
  suggestions,
});

export const teacherModule = staffModule(teacherHandlers, ["আজ আমার ক্লাস", "কোন হাজিরা বাকি?", "কোন নম্বর বাকি?", "অপেক্ষমাণ প্রশ্ন"]);
export const accountantModule = staffModule(accountantHandlers, ["আজকের আদায়", "মোট বকেয়া", "অপেক্ষমাণ মওকুফ", "ফি-সংক্রান্ত প্রশ্ন"]);
export const leaderModule = staffModule(leaderHandlers, ["কী অনুমোদন বাকি?", "আজকের হাজিরা", "আজকের আদায়", "খোলা প্রশ্ন"]);
