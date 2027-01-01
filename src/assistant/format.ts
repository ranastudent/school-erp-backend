import { toBnDigits, WEEKDAY_BN } from "./nlu.js";
import type { Day, Lang } from "./types.js";

const MONTHS = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"];
const EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const EN_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** 2027-06-15 → ১৫ জুন ২০২৭ */
export function bnDate(d: Date | string) {
  const x = typeof d === "string" ? new Date(d) : d;
  return `${toBnDigits(x.getUTCDate())} ${MONTHS[x.getUTCMonth()]} ${toBnDigits(x.getUTCFullYear())}`;
}

export function bnRange(a: Date, b: Date) {
  return a.getTime() === b.getTime() ? bnDate(a) : `${bnDate(a)} – ${bnDate(b)}`;
}

/** 12500 → ১২,৫০০ টাকা */
export function taka(n: number) {
  return `${toBnDigits(n.toLocaleString("en-IN"))} টাকা`;
}

export const bn = toBnDigits;

/** Everything an answer needs to speak the reader's language. Data from the DB is shown as stored. */
export function fmt(lang: Lang = "bn") {
  const en = lang === "en";
  const date = (d: Date | string) => {
    if (!en) return bnDate(d);
    const x = typeof d === "string" ? new Date(d) : d;
    return `${x.getUTCDate()} ${EN_MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
  };
  return {
    en,
    lang,
    /** Pick the Bangla or the English text. */
    t: (bnText: string, enText: string) => (en ? enText : bnText),
    n: (x: number | string) => (en ? String(x) : toBnDigits(x)),
    date,
    range: (a: Date, b: Date) => (a.getTime() === b.getTime() ? date(a) : `${date(a)} – ${date(b)}`),
    money: (x: number) => (en ? `Tk ${x.toLocaleString("en-IN")}` : taka(x)),
    weekday: (d: number) => (en ? EN_WEEKDAYS[d] : WEEKDAY_BN[d]),
    /** "আজ" / "Today", "আগামীকাল" / "Tomorrow", or the weekday. */
    day: (d: Day) => (en ? (d.kind === "today" ? "Today" : d.kind === "tomorrow" ? "Tomorrow" : EN_WEEKDAYS[d.dayOfWeek]) : d.label),
  };
}

export type Fmt = ReturnType<typeof fmt>;
