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
import { fmt } from "./format.js";
import { dhakaNow } from "./nlu.js";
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
  const { t, n, date } = fmt(ctx.lang);
  const s = sess(ctx);
  const scope = await ticketScope(s);
  if (!scope)
    return answer(t("আপনার কাছে আসা কোনো প্রশ্ন নেই (শ্রেণি শিক্ষকরা নিজের শাখার প্রশ্ন দেখেন)।", "No questions come to you (class teachers see their own section's questions)."));
  const rows = await prisma.supportTicket.findMany({ where: { ...scope, status: "OPEN" }, orderBy: { createdAt: "asc" }, take: 5 });
  const total = await prisma.supportTicket.count({ where: { ...scope, status: "OPEN" } });
  const link = inboxPath[s.role];
  if (!total)
    return answer(t("এখন উত্তরের অপেক্ষায় কোনো প্রশ্ন নেই।", "No questions are waiting for a reply."), {
      cards: link ? [{ type: "link", label: t("সহায়তা ইনবক্স", "Support inbox"), href: link }] : [],
    });
  return answer(
    t(`উত্তরের অপেক্ষায় ${n(total)}টি প্রশ্ন আছে। সবচেয়ে পুরোনোটি ${date(rows[0].createdAt)}-এর।`, `${total} questions are waiting for a reply. The oldest is from ${date(rows[0].createdAt)}.`),
    {
      cards: [
        { type: "list", title: t("অপেক্ষমাণ প্রশ্ন", "Waiting questions"), items: rows.map((x) => `${date(x.createdAt)} — ${x.message.slice(0, 80)}`) },
        ...(link ? [{ type: "link" as const, label: t("ইনবক্সে গিয়ে উত্তর দিন", "Reply in the inbox"), href: link }] : []),
      ],
    },
  );
}

// ---- teacher ----------------------------------------------------------------

const teacherHandlers: Partial<Record<Topic, Handler>> = {
  async routine(ctx) {
    const { t, n, date: fdate, weekday, day: dayName } = fmt(ctx.lang);
    const tc = await teacherOf(sess(ctx).uid);
    const day = ctx.day ?? { kind: "today" as const, dayOfWeek: dhakaNow().getUTCDay(), label: "আজ" };
    const date = dayDate(day);
    if (await isHoliday(date)) return answer(t(`${day.label} (${fdate(date)}) ছুটির দিন, ক্লাস নেই।`, `${dayName(day)} (${fdate(date)}) is a holiday — no classes.`));
    const slots = await prisma.routineSlot.findMany({
      where: { teacherId: tc.id, dayOfWeek: day.dayOfWeek },
      include: { subject: true, section: { include: { schoolClass: true } } },
      orderBy: [{ startTime: "asc" }],
    });
    if (!slots.length) return answer(t(`${day.label} (${weekday(day.dayOfWeek)}) আপনার কোনো ক্লাস নেই।`, `You have no classes ${dayName(day).toLowerCase()} (${weekday(day.dayOfWeek)}).`));
    return answer(
      t(
        `${day.label} আপনার ${n(slots.length)}টি ক্লাস; প্রথমটি ${n(slots[0].startTime)}-এ ${secName(slots[0].section)}।`,
        `${dayName(day)} you have ${slots.length} classes; the first is at ${slots[0].startTime} in ${secName(slots[0].section)}.`,
      ),
      {
        cards: [
          {
            type: "table",
            title: `${t("আমার ক্লাস", "My classes")} — ${weekday(day.dayOfWeek)}`,
            rows: slots.map(
              (x) =>
                [`${n(x.startTime)}–${n(x.endTime)}`, `${secName(x.section)} · ${x.subject?.name ?? "—"}${x.room ? ` · ${t("কক্ষ", "room")} ${x.room}` : ""}`] as [string, string],
            ),
          },
        ],
        sources: [{ label: t("ক্লাস রুটিন (লাইভ)", "Class routine (live)") }],
        suggestions: t("আগামীকাল আমার ক্লাস|কোন হাজিরা বাকি?", "My classes tomorrow|Which attendance is pending?").split("|"),
      },
    );
  },

  async attendance(ctx) {
    const { t, n, date: fdate } = fmt(ctx.lang);
    const tc = await teacherOf(sess(ctx).uid);
    const date = dayDate(ctx.day);
    if (await isHoliday(date)) return answer(t(`${fdate(date)} ছুটির দিন, হাজিরা লাগবে না।`, `${fdate(date)} is a holiday — no attendance needed.`));
    const year = await currentYear();
    const sections = await prisma.section.findMany({
      where: { OR: [{ classTeacherId: tc.id }, { subjects: { some: { teacherId: tc.id } } }] },
      include: { schoolClass: true, _count: { select: { enrollments: { where: { academicYearId: year.id } } } } },
    });
    if (!sections.length) return answer(t("আপনাকে কোনো শাখা দেওয়া হয়নি।", "You have no sections assigned."));
    const rows: [string, string][] = [];
    let pending = 0;
    for (const sec of sections) {
      const marked = await prisma.attendance.count({ where: { sectionId: sec.id, date } });
      const total = sec._count.enrollments;
      if (marked < total) pending++;
      rows.push([
        secName(sec),
        marked >= total
          ? t("হাজিরা সম্পূর্ণ", "Attendance complete")
          : t(`${n(total - marked)} জনের হাজিরা বাকি (${n(marked)}/${n(total)})`, `${total - marked} students left (${marked}/${total})`),
      ]);
    }
    return answer(
      pending
        ? t(`${fdate(date)}: ${n(pending)}টি শাখার হাজিরা বাকি।`, `${fdate(date)}: attendance is pending in ${pending} section(s).`)
        : t(`${fdate(date)}: আপনার সব শাখার হাজিরা নেওয়া হয়েছে।`, `${fdate(date)}: attendance is done in all your sections.`),
      { cards: [{ type: "table", title: `${t("হাজিরা", "Attendance")} — ${fdate(date)}`, rows }] },
    );
  },

  async marks(ctx) {
    const { t, n } = fmt(ctx.lang);
    const tc = await teacherOf(sess(ctx).uid);
    const year = await currentYear();
    const links = await prisma.sectionSubject.findMany({ where: { teacherId: tc.id }, include: { subject: true, section: { include: { schoolClass: true } } } });
    const open = await prisma.examSection.findMany({
      where: { status: "DRAFT", sectionId: { in: links.map((l) => l.sectionId) }, exam: { academicYearId: year.id } },
      include: { exam: true },
    });
    if (!open.length) return answer(t("এখন কোনো পরীক্ষার নম্বর দেওয়া বাকি নেই।", "No exam marks are pending right now."));
    const rows: [string, string][] = [];
    for (const es of open) {
      const students = await prisma.enrollment.count({ where: { sectionId: es.sectionId, academicYearId: year.id } });
      for (const l of links.filter((x) => x.sectionId === es.sectionId)) {
        const entered = await prisma.mark.count({
          where: { examId: es.examId, sectionId: es.sectionId, subjectId: l.subjectId, OR: [{ marks: { not: null } }, { absent: true }] },
        });
        if (entered < students)
          rows.push([`${es.exam.name} · ${secName(l.section)}`, `${l.subject.name}: ${t(`${n(students - entered)} জনের নম্বর বাকি`, `${students - entered} students' marks left`)}`]);
      }
    }
    if (!rows.length) return answer(t("আপনার সব বিষয়ের নম্বর দেওয়া হয়ে গেছে; শ্রেণি শিক্ষকের যাচাইয়ের অপেক্ষা।", "All your marks are entered; waiting for the class teacher to verify."));
    return answer(t(`${n(rows.length)}টি বিষয়ের নম্বর দেওয়া বাকি।`, `Marks are pending for ${rows.length} subject(s).`), {
      cards: [{ type: "table", title: t("নম্বর বাকি", "Marks pending"), rows }],
    });
  },

  async approvals(ctx) {
    const { t, n, range } = fmt(ctx.lang);
    const tc = await teacherOf(sess(ctx).uid);
    const own = await prisma.section.findMany({ where: { classTeacherId: tc.id }, include: { schoolClass: true } });
    if (!own.length) return answer(t("আপনি কোনো শাখার শ্রেণি শিক্ষক নন, তাই আপনার অনুমোদনের কিছু নেই।", "You are not a class teacher, so nothing waits for your approval."));
    const ids = own.map((x) => x.id);
    const [leaves, verify] = await Promise.all([
      prisma.leaveApplication.findMany({
        where: { status: "PENDING", sectionId: { in: ids } },
        include: { student: { include: { user: { select: { name: true } } } } },
        orderBy: { fromDate: "asc" },
      }),
      prisma.examSection.findMany({ where: { status: "DRAFT", sectionId: { in: ids } }, include: { exam: true, section: { include: { schoolClass: true } } } }),
    ]);
    const items = [
      ...leaves.map((l) => `${t("ছুটি", "Leave")}: ${l.student?.user.name ?? ""}, ${range(l.fromDate, l.toDate)}`),
      ...verify.map((v) => `${t("যাচাই বাকি", "To verify")}: ${v.exam.name} — ${secName(v.section)}`),
    ];
    if (!items.length) return answer(t("আপনার শাখায় অনুমোদন বা যাচাইয়ের কিছু বাকি নেই।", "Nothing in your section waits for approval or verification."));
    return answer(
      t(`অপেক্ষমাণ: ${n(leaves.length)}টি ছুটির আবেদন, ${n(verify.length)}টি ফলাফল যাচাই।`, `Waiting: ${leaves.length} leave application(s), ${verify.length} result verification(s).`),
      { cards: [{ type: "list", title: t("আপনার অনুমোদন", "Your approvals"), items }] },
    );
  },

  async class_teacher(ctx) {
    const { t } = fmt(ctx.lang);
    const tc = await teacherOf(sess(ctx).uid);
    const own = await prisma.section.findMany({ where: { classTeacherId: tc.id }, include: { schoolClass: true } });
    return answer(
      own.length
        ? t(`আপনি ${own.map(secName).join(", ")} শাখার শ্রেণি শিক্ষক।`, `You are the class teacher of ${own.map(secName).join(", ")}.`)
        : t("আপনি কোনো শাখার শ্রেণি শিক্ষক নন।", "You are not a class teacher of any section."),
    );
  },

  async leave_apply(ctx) {
    const { t } = fmt(ctx.lang);
    const d = dayDate({ kind: "tomorrow", dayOfWeek: 0, label: "" }).toISOString().slice(0, 10);
    return answer(
      t(
        'ছুটির আবেদনের ফর্ম নিচে দেওয়া হলো। তারিখ ও কারণ দেখে "আবেদন জমা দিন" চাপুন — আমি নিজে কিছু জমা দিই না।',
        'Here is the leave form. Check the dates and reason, then press "Submit application" — I never submit anything myself.',
      ),
      { cards: [{ type: "leave_form", prefill: { fromDate: d, toDate: d, reason: "" } }] },
    );
  },
  leave_status: personalHandlers.leave_status,
  notices: personalHandlers.notices,
  tickets: openTickets,
  exams: personalHandlers.exams,
};

// ---- accounts (accountant, headmaster, admin) --------------------------------

async function collection(ctx: Ctx): Promise<Answer> {
  const { t, n, money } = fmt(ctx.lang);
  const a = await accountsSummary();
  return answer(
    t(
      `আজ আদায় ${money(a.collectedToday)}, এ মাসে ${money(a.collectedThisMonth)}। মোট বকেয়া ${money(a.outstanding)}।`,
      `Collected today ${money(a.collectedToday)}, this month ${money(a.collectedThisMonth)}. Total outstanding ${money(a.outstanding)}.`,
    ),
    {
      cards: [
        {
          type: "table",
          title: t("আদায়ের হিসাব", "Collections"),
          rows: [
            [t("আজ", "Today"), money(a.collectedToday)],
            [t("এ মাসে", "This month"), money(a.collectedThisMonth)],
            [t("মোট আদায়", "Total collected"), t(`${money(a.collected)} (${n(a.paymentCount)}টি পেমেন্ট)`, `${money(a.collected)} (${a.paymentCount} payments)`)],
            ...a.byMethod.map((m) => [m.method, money(m.amount)] as [string, string]),
          ],
        },
      ],
      sources: [{ label: t("ফি হিসাব (লাইভ)", "Fee accounts (live)") }],
    },
  );
}

async function duesOverview(ctx: Ctx): Promise<Answer> {
  const { t, n, money } = fmt(ctx.lang);
  const a = await accountsSummary();
  const dues = await studentDues(null);
  const top = [...dues.entries()]
    .filter(([, d]) => d.due > 0)
    .sort((x, y) => y[1].due - x[1].due)
    .slice(0, 5);
  const names = await prisma.student.findMany({ where: { id: { in: top.map(([id]) => id) } }, include: { user: { select: { name: true } } } });
  const nameOf = new Map(names.map((x) => [x.id, `${x.user.name} (${x.studentNo})`]));
  return answer(
    t(`মোট বকেয়া ${money(a.outstanding)}; ${n(a.studentsWithDues)} জন শিক্ষার্থীর বকেয়া আছে।`, `Total outstanding ${money(a.outstanding)}; ${a.studentsWithDues} students have dues.`),
    {
      cards: top.length
        ? [{ type: "table", title: t("সবচেয়ে বেশি বকেয়া", "Largest dues"), rows: top.map(([id, d]) => [nameOf.get(id) ?? id, money(d.due)] as [string, string]) }]
        : [],
      sources: [{ label: t("ফি হিসাব (লাইভ)", "Fee accounts (live)") }],
    },
  );
}

async function pendingWaivers(ctx: Ctx): Promise<Answer> {
  const { t, n, money } = fmt(ctx.lang);
  const rows = await prisma.waiver.findMany({
    where: { status: "PENDING" },
    include: { student: { include: { user: { select: { name: true } } } } },
    orderBy: { createdAt: "asc" },
    take: 10,
  });
  if (!rows.length) return answer(t("কোনো মওকুফ আবেদন অপেক্ষায় নেই।", "No waiver requests are waiting."));
  const sum = rows.reduce((a, w) => a + w.amount, 0);
  return answer(
    t(`${n(rows.length)}টি মওকুফ আবেদন প্রধান শিক্ষকের অনুমোদনের অপেক্ষায়, মোট ${money(sum)}।`, `${rows.length} waiver request(s) wait for the headmaster's approval, ${money(sum)} in total.`),
    { cards: [{ type: "table", title: t("অপেক্ষমাণ মওকুফ", "Pending waivers"), rows: rows.map((w) => [w.student.user.name, `${money(w.amount)} — ${w.reason}`] as [string, string]) }] },
  );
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
  async approvals(ctx) {
    const { t, n, range, money } = fmt(ctx.lang);
    const year = await currentYear();
    const [leaves, waivers, publish] = await Promise.all([
      prisma.leaveApplication.findMany({ where: { status: "PENDING" }, include: { applicant: { select: { name: true } } }, orderBy: { fromDate: "asc" } }),
      prisma.waiver.aggregate({ where: { status: "PENDING" }, _count: true, _sum: { amount: true } }),
      prisma.examSection.findMany({ where: { status: "VERIFIED", exam: { academicYearId: year.id } }, include: { exam: true, section: { include: { schoolClass: true } } } }),
    ]);
    const items = [
      ...leaves.map(
        (l) => `${t("ছুটি", "Leave")}: ${l.applicant.name} (${l.applicantRole === "TEACHER" ? t("শিক্ষক", "teacher") : t("শিক্ষার্থী", "student")}), ${range(l.fromDate, l.toDate)}`,
      ),
      ...(waivers._count ? [t(`মওকুফ: ${n(waivers._count)}টি, মোট ${money(waivers._sum.amount ?? 0)}`, `Waivers: ${waivers._count}, ${money(waivers._sum.amount ?? 0)} in total`)] : []),
      ...publish.map((p) => `${t("ফলাফল প্রকাশের অপেক্ষায়", "Result waiting to be published")}: ${p.exam.name} — ${secName(p.section)}`),
    ];
    if (!items.length) return answer(t("এখন কোনো অনুমোদন বাকি নেই।", "Nothing is waiting for approval."));
    return answer(
      t(
        `অনুমোদন বাকি: ${n(leaves.length)}টি ছুটি, ${n(waivers._count)}টি মওকুফ, ${n(publish.length)}টি ফলাফল প্রকাশ।`,
        `Waiting for approval: ${leaves.length} leave(s), ${waivers._count} waiver(s), ${publish.length} result(s) to publish.`,
      ),
      { cards: [{ type: "list", title: t("অনুমোদনের অপেক্ষায়", "Waiting for approval"), items }] },
    );
  },

  async attendance(ctx) {
    const { t, n, date: fdate } = fmt(ctx.lang);
    const date = dayDate(ctx.day);
    if (await isHoliday(date)) return answer(t(`${fdate(date)} ছুটির দিন।`, `${fdate(date)} is a holiday.`));
    const year = await currentYear();
    const sections = await prisma.section.findMany({
      where: { enrollments: { some: { academicYearId: year.id } } },
      include: { schoolClass: true, _count: { select: { enrollments: { where: { academicYearId: year.id } } } } },
    });
    const grouped = await prisma.attendance.groupBy({ by: ["sectionId", "status"], where: { date }, _count: true });
    const NOT_TAKEN = t("হাজিরা নেওয়া হয়নি", "Not taken");
    let present = 0;
    let marked = 0;
    const rows: [string, string][] = [];
    for (const sec of sections) {
      const g = grouped.filter((x) => x.sectionId === sec.id);
      const m = g.reduce((a, x) => a + x._count, 0);
      const p = g.filter((x) => x.status === "PRESENT" || x.status === "LATE").reduce((a, x) => a + x._count, 0);
      marked += m;
      present += p;
      const left = sec._count.enrollments - m;
      rows.push([
        secName(sec),
        m ? `${t("উপস্থিত", "Present")} ${n(p)}/${n(m)}${m < sec._count.enrollments ? t(` (${n(left)} জন বাকি)`, ` (${left} left)`) : ""}` : NOT_TAKEN,
      ]);
    }
    const notDone = rows.filter((r) => r[1] === NOT_TAKEN).length;
    const pct = marked ? Math.round((present / marked) * 100) : 0;
    return answer(
      t(
        `${fdate(date)}: ${marked ? `উপস্থিতি ${n(pct)}% (${n(present)}/${n(marked)})` : "এখনো কোনো হাজিরা নেওয়া হয়নি"}${notDone ? `; ${n(notDone)}টি শাখার হাজিরা বাকি` : ""}।`,
        `${fdate(date)}: ${marked ? `attendance ${pct}% (${present}/${marked})` : "no attendance taken yet"}${notDone ? `; ${notDone} section(s) still to take` : ""}.`,
      ),
      { cards: [{ type: "table", title: `${t("হাজিরা", "Attendance")} — ${fdate(date)}`, rows }] },
    );
  },

  async inquiries(ctx) {
    const { t, n, date } = fmt(ctx.lang);
    const rows = await prisma.inquiry.findMany({ where: { status: "NEW" }, orderBy: { createdAt: "desc" }, take: 5 });
    const total = await prisma.inquiry.count({ where: { status: "NEW" } });
    if (!total) return answer(t("ওয়েবসাইট থেকে নতুন কোনো জিজ্ঞাসা নেই।", "No new inquiries from the website."));
    return answer(t(`ওয়েবসাইট থেকে ${n(total)}টি নতুন জিজ্ঞাসা আছে।`, `${total} new inquiries from the website.`), {
      cards: [{ type: "list", title: t("নতুন জিজ্ঞাসা", "New inquiries"), items: rows.map((q) => `${date(q.createdAt)} — ${q.name}: ${q.subject}`) }],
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

const staffModule = (handlers: Partial<Record<Topic, Handler>>, suggestions: { bn: string[]; en: string[] }): RoleModule => ({
  handlers,
  about: STAFF_ABOUT,
  // Staff have nobody above the ERP to hand over to: say what the assistant can do.
  handover: (ctx) =>
    answer(
      fmt(ctx.lang).t(
        "এই প্রশ্নের উত্তর আমি ERP-র তথ্য থেকে দিতে পারছি না। আমি ক্লাস, হাজিরা, নম্বর, অনুমোদন, আদায়, বকেয়া, ছুটি ও অপেক্ষমাণ প্রশ্নের হিসাব দিতে পারি।",
        "I can't answer this from the ERP's records. I can report on classes, attendance, marks, approvals, collections, dues, leave and waiting questions.",
      ),
      { handover: true, suggestions: suggestions[ctx.lang] },
    ),
  suggestions,
});

export const teacherModule = staffModule(teacherHandlers, {
  bn: ["আজ আমার ক্লাস", "কোন হাজিরা বাকি?", "কোন নম্বর বাকি?", "অপেক্ষমাণ প্রশ্ন"],
  en: ["My classes today", "Which attendance is pending?", "Which marks are pending?", "Open questions"],
});
export const accountantModule = staffModule(accountantHandlers, {
  bn: ["আজকের আদায়", "মোট বকেয়া", "অপেক্ষমাণ মওকুফ", "ফি-সংক্রান্ত প্রশ্ন"],
  en: ["Today's collection", "Total dues", "Pending waivers", "Fee questions"],
});
export const leaderModule = staffModule(leaderHandlers, {
  bn: ["কী অনুমোদন বাকি?", "আজকের হাজিরা", "আজকের আদায়", "খোলা প্রশ্ন"],
  en: ["What approvals are pending?", "Today's attendance", "Today's collection", "Open questions"],
});
