// Step 2 — students and guardians. Every answer here is written by code from
// the user's OWN records (guardian: own children only); nothing personal is
// ever sent to the AI. Dues lock applies: no result while dues are pending.
import { prisma } from "../lib/db.js";
import { currentYear } from "../lib/http.js";
import { currentEnrollment } from "../lib/access.js";
import type { SessionPayload } from "../lib/session.js";
import { studentDue } from "../lib/fees.js";
import { studentRecords } from "../routes/attendance.js";
import { examOverview, examView, studentInExam, tabulate } from "../routes/exams.js";
import { statement } from "../routes/fees.js";
import { feedWhere } from "../routes/notices.js";
import { sectionRoutine } from "../routes/routine.js";
import { isHoliday } from "../routes/calendar.js";
import { bn, bnDate, bnRange, taka } from "./format.js";
import { dhakaNow, normalize, WEEKDAY_BN } from "./nlu.js";
import { answer, type Answer } from "./public.js";
import type { Handler, RoleModule } from "./engine.js";
import type { Ctx, Day, Topic } from "./types.js";

export type Kid = { id: string; name: string };

/** Students this user may ask about: a student → self; a guardian → own children (narrowed by selection or name). */
export async function kidsFor(ctx: Ctx): Promise<Kid[]> {
  const s = ctx.session as SessionPayload;
  if (s.role === "STUDENT") {
    const st = await prisma.student.findUnique({ where: { userId: s.uid }, include: { user: { select: { name: true } } } });
    return st ? [{ id: st.id, name: st.user.name }] : [];
  }
  if (s.role === "GUARDIAN") {
    const g = await prisma.guardian.findUnique({
      where: { userId: s.uid },
      include: { children: { include: { user: { select: { name: true } } }, orderBy: { studentNo: "asc" } } },
    });
    const all = (g?.children ?? []).map((c) => ({ id: c.id, name: c.user.name }));
    if (ctx.studentId) {
      const one = all.filter((k) => k.id === ctx.studentId); // never trust the id: must be own child
      if (one.length) return one;
    }
    const t = normalize(ctx.message);
    const named = all.filter((k) => k.name.split(/\s+/).some((w) => w.length > 1 && t.includes(normalize(w))));
    return named.length ? named : all;
  }
  return [];
}

const dayDate = (d: Day | null) => {
  const now = dhakaNow();
  const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  if (!d || d.kind === "today") return today;
  const add = d.kind === "tomorrow" ? 1 : (d.dayOfWeek - today.getUTCDay() + 7) % 7;
  return new Date(today.getTime() + add * 86_400_000);
};
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const who = (kids: Kid[], k: Kid) => (kids.length > 1 ? `${k.name}: ` : "");
const none = () => answer("আপনার কোনো শিক্ষার্থী প্রোফাইল পাওয়া যায়নি। অফিসে যোগাযোগ করুন।");

const CATEGORY: Partial<Record<Topic, string>> = {
  dues: "FEES",
  fees: "FEES",
  result: "ACADEMIC",
  exams: "ACADEMIC",
  admit_card: "ACADEMIC",
  marks: "ACADEMIC",
  attendance: "ATTENDANCE",
  leave_apply: "LEAVE",
  leave_status: "LEAVE",
};

export function ticketHandover(ctx: Ctx, topic: Topic = "unknown", why = "এই প্রশ্নের উত্তর আমার কাছে নেই।"): Answer {
  return answer(`${why} প্রশ্নটি শিক্ষক বা অফিসে পাঠিয়ে দিন; উত্তর এলে "সহায়তা" পাতায় দেখতে পাবেন।`, {
    handover: true,
    cards: [
      {
        type: "ticket_form",
        prefill: { subject: "সহায়কের মাধ্যমে প্রশ্ন", message: ctx.message.slice(0, 1000), category: CATEGORY[topic] ?? "GENERAL", ...(ctx.studentId ? { studentId: ctx.studentId } : {}) },
      },
    ],
  });
}

export const personalHandlers: Partial<Record<Topic, Handler>> = {
  async human(ctx) {
    return ticketHandover(ctx, "unknown", "ঠিক আছে।");
  },

  async dues(ctx) {
    const kids = await kidsFor(ctx);
    if (!kids.length) return none();
    const lines: string[] = [];
    const rows: [string, string][] = [];
    for (const k of kids) {
      const st = await statement(k.id);
      lines.push(st.totals.due > 0 ? `${who(kids, k)}মোট বকেয়া ${taka(st.totals.due)}।` : `${who(kids, k)}কোনো বকেয়া নেই।`);
      for (const inv of st.invoices.filter((i) => i.due > 0))
        rows.push([`${kids.length > 1 ? k.name + " — " : ""}${inv.title}`, `${taka(inv.due)} বাকি, শেষ তারিখ ${bnDate(inv.dueOn)}${inv.overdue ? " (মেয়াদোত্তীর্ণ)" : ""}`]);
      const last = await prisma.payment.findFirst({ where: { studentId: k.id }, orderBy: { paidOn: "desc" } });
      if (last) lines.push(`${who(kids, k)}শেষ পেমেন্ট ${taka(last.amount)}, ${bnDate(last.paidOn)} (রসিদ ${last.receiptNo})।`);
    }
    return answer(lines.join("\n"), {
      cards: rows.length ? [{ type: "table", title: "বাকি ইনভয়েস", rows }] : [],
      sources: [{ label: "ফি হিসাব (লাইভ)" }],
      suggestions: ["প্রবেশপত্র পাওয়া যাবে?", "এ মাসের হাজিরা"],
    });
  },

  async attendance(ctx) {
    const kids = await kidsFor(ctx);
    if (!kids.length) return none();
    const lines: string[] = [];
    for (const k of kids) {
      if (ctx.day) {
        const d = dayDate(ctx.day);
        const r = await prisma.attendance.findUnique({ where: { studentId_date: { studentId: k.id, date: d } } });
        const label = { PRESENT: "উপস্থিত", ABSENT: "অনুপস্থিত", LATE: "দেরিতে উপস্থিত", LEAVE: "ছুটিতে" } as const;
        lines.push(`${who(kids, k)}${ctx.day.label} (${bnDate(d)}) ${r ? label[r.status] : "এখনো হাজিরা নেওয়া হয়নি"}।`);
        continue;
      }
      const rec = await studentRecords(k.id, {});
      const s = rec.summary;
      if (!s.total) {
        lines.push(`${who(kids, k)}এই শিক্ষাবর্ষে এখনো হাজিরার তথ্য নেই।`);
        continue;
      }
      lines.push(
        `${who(kids, k)}এই শিক্ষাবর্ষে ${bn(s.total)} দিনের মধ্যে উপস্থিত ${bn(s.present)}, দেরি ${bn(s.late)}, অনুপস্থিত ${bn(s.absent)}, ছুটি ${bn(s.leave)} — উপস্থিতির হার ${bn(s.percent ?? 0)}%।`,
      );
      const absents = rec.records.filter((r) => r.status === "ABSENT").slice(0, 5);
      if (absents.length) lines.push(`সাম্প্রতিক অনুপস্থিতি: ${absents.map((r) => bnDate(r.date)).join(", ")}।`);
    }
    return answer(lines.join("\n"), { sources: [{ label: "হাজিরা খাতা (লাইভ)" }] });
  },

  async routine(ctx) {
    const kids = await kidsFor(ctx);
    if (!kids.length) return none();
    const day = ctx.day ?? { kind: "today" as const, dayOfWeek: dhakaNow().getUTCDay(), label: "আজ" };
    const date = dayDate(day);
    if (await isHoliday(date)) return answer(`${day.label} (${bnDate(date)}) ছুটির দিন, ক্লাস নেই।`);
    const cards = [];
    const lines: string[] = [];
    const done = new Set<string>();
    for (const k of kids) {
      const e = await currentEnrollment(k.id);
      if (!e || done.has(e.sectionId)) continue;
      done.add(e.sectionId);
      const r = await sectionRoutine(e.sectionId);
      const slots = r.slots.filter((s) => s.dayOfWeek === day.dayOfWeek);
      const title = `${kids.length > 1 ? k.name + " — " : ""}${r.section.className}-${r.section.name}, ${WEEKDAY_BN[day.dayOfWeek]}`;
      if (!slots.length) {
        lines.push(`${title}: কোনো ক্লাস নেই।`);
        continue;
      }
      lines.push(`${title}: ${bn(slots.length)}টি পিরিয়ড, প্রথমটি ${bn(slots[0].startTime)}-এ ${slots[0].subject?.name ?? ""}।`);
      cards.push({
        type: "table" as const,
        title,
        rows: slots.map((s) => [`${bn(s.periodNo)}. ${bn(s.startTime)}–${bn(s.endTime)}`, `${s.subject?.name ?? "—"}${s.teacher ? ` (${s.teacher.name})` : ""}`] as [string, string]),
      });
    }
    return answer(lines.join("\n") || "রুটিন পাওয়া যায়নি।", { cards, sources: [{ label: "ক্লাস রুটিন (লাইভ)" }], suggestions: ["আগামীকালের রুটিন"] });
  },

  async exams() {
    const year = await currentYear();
    const exams = await prisma.exam.findMany({ where: { academicYearId: year.id }, orderBy: { startsOn: "asc" } });
    if (!exams.length) return answer("এই শিক্ষাবর্ষে এখনো কোনো পরীক্ষা ঘোষণা করা হয়নি।");
    const today = dayDate(null);
    const next = exams.find((e) => e.endsOn >= today);
    return answer(next ? `পরবর্তী পরীক্ষা: ${next.name}, ${bnRange(next.startsOn, next.endsOn)}।` : "এই শিক্ষাবর্ষের সব পরীক্ষা শেষ হয়েছে।", {
      cards: [{ type: "list", title: `পরীক্ষা ${bn(year.name)}`, items: exams.map((e) => `${e.name}: ${bnRange(e.startsOn, e.endsOn)}, পূর্ণমান ${bn(e.fullMarks)}`) }],
      suggestions: ["প্রবেশপত্র পাওয়া যাবে?", "রেজাল্ট"],
    });
  },

  async admit_card(ctx) {
    const kids = await kidsFor(ctx);
    if (!kids.length) return none();
    const lines = [];
    for (const k of kids) {
      const o = await examOverview(k.id);
      if (o.locked)
        lines.push(`${who(kids, k)}${taka(o.due)} বকেয়া থাকায় প্রবেশপত্র এখন বন্ধ। বকেয়া পরিশোধ হলে সাথে সাথেই প্রবেশপত্র পাওয়া যাবে।`);
      else if (!o.exams.length) lines.push(`${who(kids, k)}এখনো কোনো পরীক্ষা ঘোষণা হয়নি।`);
      else lines.push(`${who(kids, k)}বকেয়া নেই, প্রবেশপত্র পাওয়া যাবে: ${o.exams.map((e) => e.name).join(", ")}।`);
    }
    return answer(lines.join("\n"), { sources: [{ label: "ফি হিসাব ও পরীক্ষা (লাইভ)" }] });
  },

  async result(ctx) {
    const kids = await kidsFor(ctx);
    if (!kids.length) return none();
    const lines: string[] = [];
    const cards = [];
    for (const k of kids) {
      const { due } = await studentDue(k.id);
      if (due > 0) {
        // Dues lock: say why, never the result itself.
        lines.push(`${who(kids, k)}${taka(due)} বকেয়া থাকায় ফলাফল এখন বন্ধ আছে। বকেয়া পরিশোধ হলেই ফলাফল দেখা যাবে।`);
        continue;
      }
      const o = await examOverview(k.id);
      const published = o.exams.filter((e) => e.resultPublished);
      if (!published.length) {
        lines.push(`${who(kids, k)}এখনো কোনো ফলাফল প্রকাশিত হয়নি।`);
        continue;
      }
      const ex = await prisma.exam.findUniqueOrThrow({ where: { id: published[published.length - 1].id } });
      const e = await studentInExam(ex, k.id);
      const me = (await tabulate(ex, e.sectionId)).find((r) => r.studentId === k.id);
      if (!me) continue;
      lines.push(`${who(kids, k)}${examView(ex).name}: জিপিএ ${bn(me.gpa.toFixed(2))}, গ্রেড ${me.grade}, মেধাক্রম ${bn(me.position)}।`);
      cards.push({
        type: "table" as const,
        title: `${kids.length > 1 ? k.name + " — " : ""}${ex.name}`,
        rows: me.subjects.map((s) => [s.name, s.absent ? "অনুপস্থিত (F)" : `${bn(s.marks ?? 0)} — ${s.grade}`] as [string, string]),
      });
    }
    return answer(lines.join("\n"), { cards, sources: [{ label: "প্রকাশিত ফলাফল (লাইভ)" }] });
  },

  async notices(ctx) {
    const rows = await prisma.notice.findMany({
      where: await feedWhere(ctx.session as SessionPayload),
      orderBy: [{ pinned: "desc" }, { publishedAt: "desc" }],
      take: 5,
    });
    if (!rows.length) return answer("এখন আপনার জন্য কোনো নোটিশ নেই।");
    return answer(`সাম্প্রতিক নোটিশ: ${rows[0].title} — ${rows[0].body}`, {
      cards: [{ type: "list", title: "আপনার নোটিশ", items: rows.map((n) => `${bnDate(n.publishedAt)} — ${n.title}`) }],
    });
  },

  async leave_apply(ctx) {
    const kids = await kidsFor(ctx);
    const s = ctx.session as SessionPayload;
    const from = ymd(dayDate(ctx.day ?? { kind: "tomorrow", dayOfWeek: 0, label: "" }));
    const kid = s.role === "GUARDIAN" ? kids[0] : undefined;
    if (s.role === "GUARDIAN" && kids.length > 1 && !ctx.studentId)
      return answer("কোন সন্তানের জন্য ছুটি চান? উপরের তালিকা থেকে সন্তান বেছে নিয়ে আবার লিখুন।");
    return answer(`ছুটির আবেদনের ফর্ম নিচে দেওয়া হলো${kid ? ` (${kid.name})` : ""}। তারিখ ও কারণ দেখে "আবেদন জমা দিন" চাপুন — আমি নিজে কিছু জমা দিই না।`, {
      cards: [{ type: "leave_form", prefill: { fromDate: from, toDate: from, reason: "", ...(kid ? { studentId: kid.id } : {}) } }],
    });
  },

  async leave_status(ctx) {
    const s = ctx.session as SessionPayload;
    const kids = await kidsFor(ctx);
    const rows = await prisma.leaveApplication.findMany({
      where: s.role === "GUARDIAN" ? { OR: [{ applicantId: s.uid }, { studentId: { in: kids.map((k) => k.id) } }] } : { applicantId: s.uid },
      orderBy: { createdAt: "desc" },
      take: 5,
    });
    if (!rows.length) return answer("আপনার কোনো ছুটির আবেদন নেই।", { suggestions: ["ছুটির আবেদন করতে চাই"] });
    const st = { PENDING: "অপেক্ষমাণ", APPROVED: "মঞ্জুর", REJECTED: "নামঞ্জুর", CANCELLED: "বাতিল" } as const;
    return answer(`সর্বশেষ আবেদন: ${bnRange(rows[0].fromDate, rows[0].toDate)} — ${st[rows[0].status]}।`, {
      cards: [{ type: "list", title: "ছুটির আবেদন", items: rows.map((l) => `${bnRange(l.fromDate, l.toDate)} — ${st[l.status]}${l.decisionNote ? ` (${l.decisionNote})` : ""}`) }],
    });
  },

  async class_teacher(ctx) {
    const kids = await kidsFor(ctx);
    const lines = [];
    for (const k of kids) {
      const e = await currentEnrollment(k.id);
      const t = e?.section.classTeacherId
        ? await prisma.teacher.findUnique({ where: { id: e.section.classTeacherId }, include: { user: { select: { name: true, phone: true } } } })
        : null;
      lines.push(t ? `${who(kids, k)}শ্রেণি শিক্ষক ${t.user.name}${t.user.phone ? `, ফোন ${t.user.phone}` : ""}।` : `${who(kids, k)}শ্রেণি শিক্ষক এখনো নির্ধারিত হয়নি।`);
    }
    return answer(lines.join("\n") || "তথ্য পাওয়া যায়নি।");
  },
};

const PERSONAL_ABOUT: Partial<Record<Topic, string>> = {
  dues: "my (or my child's) dues, unpaid invoices, last payment, receipt",
  attendance: "my (or my child's) attendance, absent days",
  routine: "class routine / which class today or on a day",
  exams: "exam dates of this year",
  admit_card: "admit card availability",
  result: "my (or my child's) exam result, GPA, grade",
  notices: "notices for me",
  leave_apply: "wants to apply for leave",
  leave_status: "status of my leave applications",
  class_teacher: "who the class teacher is / contact",
  human: "wants to ask a teacher or the office / complaint",
};

export const studentModule: RoleModule = {
  handlers: personalHandlers,
  about: PERSONAL_ABOUT,
  handover: (ctx) => ticketHandover(ctx),
  suggestions: ["আমার বকেয়া কত?", "আজকের রুটিন", "এ বছরের হাজিরা", "রেজাল্ট"],
};

export const guardianModule: RoleModule = {
  ...studentModule,
  suggestions: ["বকেয়া কত?", "আজ কি উপস্থিত ছিল?", "রেজাল্ট", "ছুটির আবেদন করতে চাই"],
};
