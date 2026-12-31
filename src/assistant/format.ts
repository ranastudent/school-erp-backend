import { toBnDigits } from "./nlu.js";

const MONTHS = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"];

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
