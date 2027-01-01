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
import { fmt } from "./format.js";
import { dhakaNow, normalize } from "./nlu.js";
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
const none = (ctx: Ctx) =>
  answer(fmt(ctx.lang).t("আপনার কোনো শিক্ষার্থী প্রোফাইল পাওয়া যায়নি। অফিসে যোগাযোগ করুন।", "No student profile was found for you. Please contact the office."));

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

export function ticketHandover(ctx: Ctx, topic: Topic = "unknown", why?: string): Answer {
  const { t } = fmt(ctx.lang);
  const reason = why ?? t("এই প্রশ্নের উত্তর আমার কাছে নেই।", "I don't have the answer to this.");
  return answer(
    `${reason} ${t('প্রশ্নটি শিক্ষক বা অফিসে পাঠিয়ে দিন; উত্তর এলে "সহায়তা" পাতায় দেখতে পাবেন।', 'Send it to a teacher or the office; the reply will show on the "Support" page.')}`,
    {
      handover: true,
      cards: [
        {
          type: "ticket_form",
          prefill: {
            subject: t("সহায়কের মাধ্যমে প্রশ্ন", "Question through the assistant"),
            message: ctx.message.slice(0, 1000),
            category: CATEGORY[topic] ?? "GENERAL",
            ...(ctx.studentId ? { studentId: ctx.studentId } : {}),
          },
        },
      ],
    },
  );
}

export const personalHandlers: Partial<Record<Topic, Handler>> = {
  async human(ctx) {
    return ticketHandover(ctx, "unknown", fmt(ctx.lang).t("ঠিক আছে।", "Sure."));
  },

  async dues(ctx) {
    const { t, date, money } = fmt(ctx.lang);
    const kids = await kidsFor(ctx);
    if (!kids.length) return none(ctx);
    const lines: string[] = [];
    const rows: [string, string][] = [];
    for (const k of kids) {
      const st = await statement(k.id);
      lines.push(
        st.totals.due > 0
          ? `${who(kids, k)}${t(`মোট বকেয়া ${money(st.totals.due)}।`, `Total due ${money(st.totals.due)}.`)}`
          : `${who(kids, k)}${t("কোনো বকেয়া নেই।", "Nothing is due.")}`,
      );
      for (const inv of st.invoices.filter((x) => x.due > 0))
        rows.push([
          `${kids.length > 1 ? k.name + " — " : ""}${inv.title}`,
          t(
            `${money(inv.due)} বাকি, শেষ তারিখ ${date(inv.dueOn)}${inv.overdue ? " (মেয়াদোত্তীর্ণ)" : ""}`,
            `${money(inv.due)} due by ${date(inv.dueOn)}${inv.overdue ? " (overdue)" : ""}`,
          ),
        ]);
      const last = await prisma.payment.findFirst({ where: { studentId: k.id }, orderBy: { paidOn: "desc" } });
      if (last)
        lines.push(
          `${who(kids, k)}${t(`শেষ পেমেন্ট ${money(last.amount)}, ${date(last.paidOn)} (রসিদ ${last.receiptNo})।`, `Last payment ${money(last.amount)} on ${date(last.paidOn)} (receipt ${last.receiptNo}).`)}`,
        );
    }
    return answer(lines.join("\n"), {
      cards: rows.length ? [{ type: "table", title: t("বাকি ইনভয়েস", "Unpaid invoices"), rows }] : [],
      sources: [{ label: t("ফি হিসাব (লাইভ)", "Fee account (live)") }],
      suggestions: t("প্রবেশপত্র পাওয়া যাবে?|এ মাসের হাজিরা", "Can I get the admit card?|Attendance this month").split("|"),
    });
  },

  async attendance(ctx) {
    const { t, n, date, day: dayName } = fmt(ctx.lang);
    const kids = await kidsFor(ctx);
    if (!kids.length) return none(ctx);
    const lines: string[] = [];
    for (const k of kids) {
      if (ctx.day) {
        const d = dayDate(ctx.day);
        const r = await prisma.attendance.findUnique({ where: { studentId_date: { studentId: k.id, date: d } } });
        const label = {
          PRESENT: t("উপস্থিত", "present"),
          ABSENT: t("অনুপস্থিত", "absent"),
          LATE: t("দেরিতে উপস্থিত", "late"),
          LEAVE: t("ছুটিতে", "on leave"),
        } as const;
        lines.push(
          `${who(kids, k)}${dayName(ctx.day)} (${date(d)}) ${r ? label[r.status] : t("এখনো হাজিরা নেওয়া হয়নি", "attendance not taken yet")}${t("।", ".")}`,
        );
        continue;
      }
      const rec = await studentRecords(k.id, {});
      const s = rec.summary;
      if (!s.total) {
        lines.push(`${who(kids, k)}${t("এই শিক্ষাবর্ষে এখনো হাজিরার তথ্য নেই।", "No attendance recorded this academic year yet.")}`);
        continue;
      }
      lines.push(
        `${who(kids, k)}${t(
          `এই শিক্ষাবর্ষে ${n(s.total)} দিনের মধ্যে উপস্থিত ${n(s.present)}, দেরি ${n(s.late)}, অনুপস্থিত ${n(s.absent)}, ছুটি ${n(s.leave)} — উপস্থিতির হার ${n(s.percent ?? 0)}%।`,
          `This academic year, of ${s.total} days: present ${s.present}, late ${s.late}, absent ${s.absent}, leave ${s.leave} — attendance ${s.percent ?? 0}%.`,
        )}`,
      );
      const absents = rec.records.filter((r) => r.status === "ABSENT").slice(0, 5);
      if (absents.length) lines.push(`${t("সাম্প্রতিক অনুপস্থিতি", "Recent absences")}: ${absents.map((r) => date(r.date)).join(", ")}${t("।", ".")}`);
    }
    return answer(lines.join("\n"), { sources: [{ label: t("হাজিরা খাতা (লাইভ)", "Attendance register (live)") }] });
  },

  async routine(ctx) {
    const { t, n, date: fdate, weekday, day: dayName } = fmt(ctx.lang);
    const kids = await kidsFor(ctx);
    if (!kids.length) return none(ctx);
    const day = ctx.day ?? { kind: "today" as const, dayOfWeek: dhakaNow().getUTCDay(), label: "আজ" };
    const date = dayDate(day);
    if (await isHoliday(date)) return answer(t(`${day.label} (${fdate(date)}) ছুটির দিন, ক্লাস নেই।`, `${dayName(day)} (${fdate(date)}) is a holiday — no classes.`));
    const cards = [];
    const lines: string[] = [];
    const done = new Set<string>();
    for (const k of kids) {
      const e = await currentEnrollment(k.id);
      if (!e || done.has(e.sectionId)) continue;
      done.add(e.sectionId);
      const r = await sectionRoutine(e.sectionId);
      const slots = r.slots.filter((x) => x.dayOfWeek === day.dayOfWeek);
      const title = `${kids.length > 1 ? k.name + " — " : ""}${r.section.className}-${r.section.name}, ${weekday(day.dayOfWeek)}`;
      if (!slots.length) {
        lines.push(`${title}: ${t("কোনো ক্লাস নেই।", "no classes.")}`);
        continue;
      }
      lines.push(
        `${title}: ${t(
          `${n(slots.length)}টি পিরিয়ড, প্রথমটি ${n(slots[0].startTime)}-এ ${slots[0].subject?.name ?? ""}।`,
          `${slots.length} periods, the first at ${slots[0].startTime} — ${slots[0].subject?.name ?? ""}.`,
        )}`,
      );
      cards.push({
        type: "table" as const,
        title,
        rows: slots.map(
          (x) => [`${n(x.periodNo)}. ${n(x.startTime)}–${n(x.endTime)}`, `${x.subject?.name ?? "—"}${x.teacher ? ` (${x.teacher.name})` : ""}`] as [string, string],
        ),
      });
    }
    return answer(lines.join("\n") || t("রুটিন পাওয়া যায়নি।", "No routine found."), {
      cards,
      sources: [{ label: t("ক্লাস রুটিন (লাইভ)", "Class routine (live)") }],
      suggestions: [t("আগামীকালের রুটিন", "Tomorrow's routine")],
    });
  },

  async exams(ctx) {
    const { t, n, range } = fmt(ctx.lang);
    const year = await currentYear();
    const exams = await prisma.exam.findMany({ where: { academicYearId: year.id }, orderBy: { startsOn: "asc" } });
    if (!exams.length) return answer(t("এই শিক্ষাবর্ষে এখনো কোনো পরীক্ষা ঘোষণা করা হয়নি।", "No exams have been announced this academic year yet."));
    const today = dayDate(null);
    const next = exams.find((e) => e.endsOn >= today);
    return answer(
      next
        ? t(`পরবর্তী পরীক্ষা: ${next.name}, ${range(next.startsOn, next.endsOn)}।`, `Next exam: ${next.name}, ${range(next.startsOn, next.endsOn)}.`)
        : t("এই শিক্ষাবর্ষের সব পরীক্ষা শেষ হয়েছে।", "All exams of this academic year are over."),
      {
        cards: [
          {
            type: "list",
            title: t(`পরীক্ষা ${n(year.name)}`, `Exams ${year.name}`),
            items: exams.map((e) => t(`${e.name}: ${range(e.startsOn, e.endsOn)}, পূর্ণমান ${n(e.fullMarks)}`, `${e.name}: ${range(e.startsOn, e.endsOn)}, full marks ${e.fullMarks}`)),
          },
        ],
        suggestions: t("প্রবেশপত্র পাওয়া যাবে?|রেজাল্ট", "Can I get the admit card?|Results").split("|"),
      },
    );
  },

  async admit_card(ctx) {
    const { t, money } = fmt(ctx.lang);
    const kids = await kidsFor(ctx);
    if (!kids.length) return none(ctx);
    const lines = [];
    for (const k of kids) {
      const o = await examOverview(k.id);
      if (o.locked)
        lines.push(
          `${who(kids, k)}${t(
            `${money(o.due)} বকেয়া থাকায় প্রবেশপত্র এখন বন্ধ। বকেয়া পরিশোধ হলে সাথে সাথেই প্রবেশপত্র পাওয়া যাবে।`,
            `The admit card is locked because ${money(o.due)} is due. It becomes available as soon as the dues are paid.`,
          )}`,
        );
      else if (!o.exams.length) lines.push(`${who(kids, k)}${t("এখনো কোনো পরীক্ষা ঘোষণা হয়নি।", "No exam has been announced yet.")}`);
      else lines.push(`${who(kids, k)}${t("বকেয়া নেই, প্রবেশপত্র পাওয়া যাবে", "Nothing is due — admit card available for")}: ${o.exams.map((e) => e.name).join(", ")}${t("।", ".")}`);
    }
    return answer(lines.join("\n"), { sources: [{ label: t("ফি হিসাব ও পরীক্ষা (লাইভ)", "Fee account and exams (live)") }] });
  },

  async result(ctx) {
    const { t, n, money } = fmt(ctx.lang);
    const kids = await kidsFor(ctx);
    if (!kids.length) return none(ctx);
    const lines: string[] = [];
    const cards = [];
    for (const k of kids) {
      const { due } = await studentDue(k.id);
      if (due > 0) {
        // Dues lock: say why, never the result itself.
        lines.push(
          `${who(kids, k)}${t(
            `${money(due)} বকেয়া থাকায় ফলাফল এখন বন্ধ আছে। বকেয়া পরিশোধ হলেই ফলাফল দেখা যাবে।`,
            `The result is locked because ${money(due)} is due. It can be seen as soon as the dues are paid.`,
          )}`,
        );
        continue;
      }
      const o = await examOverview(k.id);
      const published = o.exams.filter((e) => e.resultPublished);
      if (!published.length) {
        lines.push(`${who(kids, k)}${t("এখনো কোনো ফলাফল প্রকাশিত হয়নি।", "No result has been published yet.")}`);
        continue;
      }
      const ex = await prisma.exam.findUniqueOrThrow({ where: { id: published[published.length - 1].id } });
      const e = await studentInExam(ex, k.id);
      const me = (await tabulate(ex, e.sectionId)).find((r) => r.studentId === k.id);
      if (!me) continue;
      lines.push(
        `${who(kids, k)}${examView(ex).name}: ${t(
          `জিপিএ ${n(me.gpa.toFixed(2))}, গ্রেড ${me.grade}, মেধাক্রম ${n(me.position)}।`,
          `GPA ${me.gpa.toFixed(2)}, grade ${me.grade}, position ${me.position}.`,
        )}`,
      );
      cards.push({
        type: "table" as const,
        title: `${kids.length > 1 ? k.name + " — " : ""}${ex.name}`,
        rows: me.subjects.map((x) => [x.name, x.absent ? t("অনুপস্থিত (F)", "Absent (F)") : `${n(x.marks ?? 0)} — ${x.grade}`] as [string, string]),
      });
    }
    return answer(lines.join("\n"), { cards, sources: [{ label: t("প্রকাশিত ফলাফল (লাইভ)", "Published results (live)") }] });
  },

  async notices(ctx) {
    const { t, date } = fmt(ctx.lang);
    const rows = await prisma.notice.findMany({
      where: await feedWhere(ctx.session as SessionPayload),
      orderBy: [{ pinned: "desc" }, { publishedAt: "desc" }],
      take: 5,
    });
    if (!rows.length) return answer(t("এখন আপনার জন্য কোনো নোটিশ নেই।", "There are no notices for you right now."));
    return answer(`${t("সাম্প্রতিক নোটিশ", "Latest notice")}: ${rows[0].title} — ${rows[0].body}`, {
      cards: [{ type: "list", title: t("আপনার নোটিশ", "Your notices"), items: rows.map((x) => `${date(x.publishedAt)} — ${x.title}`) }],
    });
  },

  async leave_apply(ctx) {
    const { t } = fmt(ctx.lang);
    const kids = await kidsFor(ctx);
    const s = ctx.session as SessionPayload;
    const from = ymd(dayDate(ctx.day ?? { kind: "tomorrow", dayOfWeek: 0, label: "" }));
    const kid = s.role === "GUARDIAN" ? kids[0] : undefined;
    if (s.role === "GUARDIAN" && kids.length > 1 && !ctx.studentId)
      return answer(t("কোন সন্তানের জন্য ছুটি চান? উপরের তালিকা থেকে সন্তান বেছে নিয়ে আবার লিখুন।", "Which child is the leave for? Pick the child in the list above and write again."));
    return answer(
      t(
        `ছুটির আবেদনের ফর্ম নিচে দেওয়া হলো${kid ? ` (${kid.name})` : ""}। তারিখ ও কারণ দেখে "আবেদন জমা দিন" চাপুন — আমি নিজে কিছু জমা দিই না।`,
        `Here is the leave form${kid ? ` (${kid.name})` : ""}. Check the dates and reason, then press "Submit application" — I never submit anything myself.`,
      ),
      { cards: [{ type: "leave_form", prefill: { fromDate: from, toDate: from, reason: "", ...(kid ? { studentId: kid.id } : {}) } }] },
    );
  },

  async leave_status(ctx) {
    const { t, range } = fmt(ctx.lang);
    const s = ctx.session as SessionPayload;
    const kids = await kidsFor(ctx);
    const rows = await prisma.leaveApplication.findMany({
      where: s.role === "GUARDIAN" ? { OR: [{ applicantId: s.uid }, { studentId: { in: kids.map((k) => k.id) } }] } : { applicantId: s.uid },
      orderBy: { createdAt: "desc" },
      take: 5,
    });
    if (!rows.length) return answer(t("আপনার কোনো ছুটির আবেদন নেই।", "You have no leave applications."), { suggestions: [t("ছুটির আবেদন করতে চাই", "I want to apply for leave")] });
    const st = {
      PENDING: t("অপেক্ষমাণ", "pending"),
      APPROVED: t("মঞ্জুর", "approved"),
      REJECTED: t("নামঞ্জুর", "rejected"),
      CANCELLED: t("বাতিল", "cancelled"),
    } as const;
    return answer(`${t("সর্বশেষ আবেদন", "Latest application")}: ${range(rows[0].fromDate, rows[0].toDate)} — ${st[rows[0].status]}${t("।", ".")}`, {
      cards: [
        {
          type: "list",
          title: t("ছুটির আবেদন", "Leave applications"),
          items: rows.map((l) => `${range(l.fromDate, l.toDate)} — ${st[l.status]}${l.decisionNote ? ` (${l.decisionNote})` : ""}`),
        },
      ],
    });
  },

  async class_teacher(ctx) {
    const { t } = fmt(ctx.lang);
    const kids = await kidsFor(ctx);
    const lines = [];
    for (const k of kids) {
      const e = await currentEnrollment(k.id);
      const ct = e?.section.classTeacherId
        ? await prisma.teacher.findUnique({ where: { id: e.section.classTeacherId }, include: { user: { select: { name: true, phone: true } } } })
        : null;
      lines.push(
        ct
          ? `${who(kids, k)}${t("শ্রেণি শিক্ষক", "Class teacher:")} ${ct.user.name}${ct.user.phone ? t(`, ফোন ${ct.user.phone}`, `, phone ${ct.user.phone}`) : ""}${t("।", ".")}`
          : `${who(kids, k)}${t("শ্রেণি শিক্ষক এখনো নির্ধারিত হয়নি।", "No class teacher has been assigned yet.")}`,
      );
    }
    return answer(lines.join("\n") || t("তথ্য পাওয়া যায়নি।", "No information found."));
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
  suggestions: {
    bn: ["আমার বকেয়া কত?", "আজকের রুটিন", "এ বছরের হাজিরা", "রেজাল্ট"],
    en: ["How much do I owe?", "Today's routine", "Attendance this year", "Results"],
  },
};

export const guardianModule: RoleModule = {
  ...studentModule,
  suggestions: {
    bn: ["বকেয়া কত?", "আজ কি উপস্থিত ছিল?", "রেজাল্ট", "ছুটির আবেদন করতে চাই"],
    en: ["How much is due?", "Was my child present today?", "Results", "I want to apply for leave"],
  },
};
