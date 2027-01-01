// Rule-based understanding (Bangla, English, Banglish). Always available; used
// when no AI key is configured, the daily AI limit is reached, or the AI fails.
import type { Day, Topic } from "./types.js";

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
export const toAsciiDigits = (s: string) => s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
export const toBnDigits = (n: number | string) => String(n).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);

export function normalize(s: string) {
  return toAsciiDigits(s)
    .toLowerCase()
    .replace(/[?!.,;:()"'“”‘’।]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Hide emails and phone numbers before any text leaves the server. */
export function maskPersonal(s: string) {
  return s
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/(\+?88)?0?1[3-9][\d\s-]{8,10}/g, "[phone]")
    .replace(/[০-৯0-9]{6,}/g, "[number]");
}

// Each topic: keywords (substring match on the normalized text). Longer phrases weigh more.
const KEYWORDS: Record<Exclude<Topic, "unknown">, string[]> = {
  greeting: ["hello", "hi ", "hey", "salam", "assalam", "আসসালামু", "সালাম", "হ্যালো", "হাই", "নমস্কার", "শুভ সকাল", "good morning", "কেমন আছ"],
  thanks: ["ধন্যবাদ", "thanks", "thank you", "dhonnobad", "dhanyabad", "শুকরিয়া", "thx"],
  human: ["মানুষের সাথে", "কারো সাথে কথা", "কথা বলতে চাই", "অফিসে কথা", "human", "real person", "talk to someone", "অভিযোগ", "complain", "complaint", "সমস্যা জানাতে"],
  admission: ["ভর্তি", "admission", "vorti", "bhorti", "ভর্তির", "admit hote", "আসন", "seat"],
  fees: ["বেতন", "ফি ", "ফি?", "ফি কত", "fee", "fees", "tuition", "beton", "মাসিক", "কত টাকা", "koto taka"],
  dues: ["বকেয়া", "বাকি", "due", "dues", "bokeya", "baki", "পরিশোধ", "payment", "পেমেন্ট", "ইনভয়েস", "invoice", "রসিদ", "receipt", "টাকা জমা"],
  holidays: ["ছুটি কবে", "ছুটির দিন", "ছুটি আছে", "holiday", "holidays", "বন্ধ", "chuti kobe", "সরকারি ছুটি"],
  calendar: ["ক্যালেন্ডার", "calendar", "অনুষ্ঠান", "event", "কর্মসূচি", "ইভেন্ট"],
  exams: ["পরীক্ষা", "exam", "porikkha", "pariksha", "পরীক্ষার সময়", "exam routine"],
  admit_card: ["প্রবেশপত্র", "admit card", "admit", "এডমিট", "অ্যাডমিট"],
  result: ["ফলাফল", "রেজাল্ট", "result", "gpa", "জিপিএ", "মার্কশিট", "marksheet", "পাসের হার", "pass rate", "গ্রেড", "grade"],
  notices: ["নোটিশ", "notice", "বিজ্ঞপ্তি", "খবর", "news", "ঘোষণা", "announcement"],
  contact: ["ফোন", "phone", "যোগাযোগ", "contact", "ঠিকানা", "address", "ইমেইল", "email", "কোথায়", "location", "মোবাইল"],
  about: ["সম্পর্কে", "about", "ইতিহাস", "history", "প্রতিষ্ঠিত", "established", "mission", "লক্ষ্য", "উদ্দেশ্য", "eiin", "পরিচিতি", "vision"],
  teachers: ["শিক্ষক কারা", "শিক্ষকবৃন্দ", "শিক্ষকদের", "teachers", "teacher list", "স্যার কারা", "কতজন শিক্ষক", "faculty"],
  classes: ["কোন কোন শ্রেণি", "শ্রেণিসমূহ", "কোন শ্রেণি পর্যন্ত", "classes", "কয়টি শাখা", "sections", "শ্রেণি আছে"],
  gallery: ["ছবি", "gallery", "গ্যালারি", "photo", "picture"],
  routine: ["রুটিন", "routine", "পিরিয়ড", "period", "কোন ক্লাস", "কি ক্লাস", "আমার ক্লাস", "my class", "কী ক্লাস", "ki class", "class ache", "ক্লাস আছে", "schedule", "সময়সূচি", "timetable"],
  attendance: ["হাজিরা", "উপস্থিত", "অনুপস্থিত", "attendance", "absent", "present", "hajira", "উপস্থিতি"],
  leave_apply: ["ছুটির আবেদন", "ছুটি চাই", "ছুটি নিতে", "ছুটি দরকার", "leave apply", "apply leave", "apply for leave", "leave application", "দরখাস্ত", "chuti chai", "chuti nite"],
  leave_status: ["ছুটির অবস্থা", "আবেদনের অবস্থা", "ছুটি মঞ্জুর", "leave status", "ছুটি কি হলো", "আবেদন কি হলো", "ছুটির আবেদনগুলো", "পেন্ডিং ছুটি", "pending leave"],
  class_teacher: ["ক্লাস টিচার", "শ্রেণি শিক্ষক", "class teacher", "শ্রেণী শিক্ষক"],
  marks: ["নম্বর দেওয়া", "নম্বর বাকি", "marks", "মার্কস", "নম্বর এন্ট্রি", "marks entry", "নম্বর ইনপুট"],
  approvals: ["অনুমোদন", "approval", "approve", "pending", "অপেক্ষমাণ", "অপেক্ষায়", "পেন্ডিং"],
  collection: ["আদায়", "collection", "কালেকশন", "কত টাকা উঠেছে", "আয়", "income", "জমা হয়েছে"],
  waivers: ["ছাড়", "waiver", "মওকুফ", "discount", "উপবৃত্তি"],
  tickets: ["টিকিট", "ticket", "সাপোর্ট", "support request", "প্রশ্নের উত্তর", "অভিভাবকের প্রশ্ন", "অপেক্ষমাণ প্রশ্ন", "খোলা প্রশ্ন", "ফি-সংক্রান্ত প্রশ্ন", "প্রশ্ন বাকি", "open ticket"],
  inquiries: ["ইনকোয়ারি", "inquiry", "inquiries", "জিজ্ঞাসা", "ওয়েবসাইটের প্রশ্ন"],
};

/** Best topic among `allowed`, or "unknown". */
export function classifyRules(text: string, allowed: Topic[]): Topic {
  const t = ` ${normalize(text)} `;
  let best: Topic = "unknown";
  let bestScore = 0;
  for (const topic of allowed) {
    if (topic === "unknown") continue;
    let score = 0;
    for (const k of KEYWORDS[topic]) if (t.includes(k)) score += k.trim().length;
    if (score > bestScore) {
      best = topic;
      bestScore = score;
    }
  }
  // "ছুটি" alone: a signed-in user asking about leave vs. a visitor asking about holidays
  if (best === "unknown" && /ছুটি|chuti|leave/.test(t)) {
    if (allowed.includes("holidays")) best = "holidays";
  }
  return best;
}

const WEEKDAYS: [number, string[], string][] = [
  [0, ["রবিবার", "রোববার", "sunday", "robibar"], "রবিবার"],
  [1, ["সোমবার", "monday", "sombar"], "সোমবার"],
  [2, ["মঙ্গলবার", "tuesday", "mongolbar"], "মঙ্গলবার"],
  [3, ["বুধবার", "wednesday", "budhbar"], "বুধবার"],
  [4, ["বৃহস্পতিবার", "thursday", "brihospotibar"], "বৃহস্পতিবার"],
  [5, ["শুক্রবার", "friday", "shukrobar"], "শুক্রবার"],
  [6, ["শনিবার", "saturday", "shonibar"], "শনিবার"],
];
export const WEEKDAY_BN = WEEKDAYS.map((w) => w[2]);

/** Today in Asia/Dhaka (UTC+6). */
export function dhakaNow() {
  return new Date(Date.now() + 6 * 3600_000);
}

export function parseDay(text: string): Day | null {
  const t = normalize(text);
  const today = dhakaNow().getUTCDay();
  if (/আগামীকাল|কালকে|tomorrow|agamikal|kalke|\bকাল\b|\bkal\b/.test(t))
    return { kind: "tomorrow", dayOfWeek: (today + 1) % 7, label: "আগামীকাল" };
  for (const [d, words, label] of WEEKDAYS) if (words.some((w) => t.includes(w))) return { kind: "weekday", dayOfWeek: d, label };
  if (/আজ|today|\baj\b|ajke/.test(t)) return { kind: "today", dayOfWeek: today, label: "আজ" };
  return null;
}
