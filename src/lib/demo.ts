// Public demo accounts: one per role, one shared password shown on the login page,
// so anyone can try the ERP without personal details. Created by the seed.
// They can read everything their role can, but only do a few self-contained writes.
import type { NextFunction, Request, Response } from "express";
import type { AppRole } from "./rbac.js";
import { verifySession } from "./session.js";

/** Not a secret: it is printed on the login page. DEMO_ACCOUNTS=off hides and disables the accounts. */
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? "demo1234";
export const demoEnabled = () => process.env.DEMO_ACCOUNTS !== "off";

export const DEMO_ACCOUNTS: { username: string; role: AppRole; name: string; label: string; note: string }[] = [
  { username: "demo.admin", role: "SUPER_ADMIN", name: "ডেমো অ্যাডমিন", label: "অ্যাডমিন", note: "সব কিছু দেখা যায়" },
  { username: "demo.headmaster", role: "HEADMASTER", name: "ডেমো প্রধান শিক্ষক", label: "প্রধান শিক্ষক", note: "অনুমোদন, হাজিরা, ফলাফল" },
  { username: "demo.teacher", role: "TEACHER", name: "ডেমো শিক্ষক", label: "শিক্ষক", note: "৮ম-A শ্রেণির শ্রেণি শিক্ষক" },
  { username: "demo.accountant", role: "ACCOUNTANT", name: "ডেমো হিসাবরক্ষক", label: "হিসাব শাখা", note: "আদায় ও বকেয়া" },
  { username: "demo.student", role: "STUDENT", name: "রাহিম হাসান", label: "শিক্ষার্থী", note: "৮ম-A, বকেয়া নেই" },
  { username: "demo.guardian", role: "GUARDIAN", name: "ডেমো অভিভাবক", label: "অভিভাবক", note: "দুই সন্তান, একজনের বকেয়া আছে" },
];

export function demoAccountsPublic() {
  if (!demoEnabled()) return { enabled: false, password: null, accounts: [] };
  return {
    enabled: true,
    password: DEMO_PASSWORD,
    accounts: DEMO_ACCOUNTS.map(({ username, role, label, note }) => ({ username, role, label, note })),
  };
}

// Writes a demo account may make: method + path pattern (everything else is 403 demo_read_only).
const ALLOWED: [string, RegExp][] = [
  ["POST", /^\/api\/auth\/login$/],
  ["POST", /^\/api\/assistant\/(public\/)?chat$/],
  ["POST", /^\/api\/assistant\/tickets$/],
  ["POST", /^\/api\/assistant\/tickets\/[^/]+\/(reply|close)$/],
  ["POST", /^\/api\/leaves$/],
  ["POST", /^\/api\/leaves\/[^/]+\/(approve|reject|cancel)$/],
  ["PUT", /^\/api\/attendance\/sections\/[^/]+$/],
  ["POST", /^\/api\/people\/students\/import\/preview$/], // checks a class list, saves nothing
  ["POST", /^\/api\/payments\/online\/init$/], // sandbox payment; demo payments are undone after 30 min
];

export async function demoGuard(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const h = req.header("authorization");
  if (!h?.startsWith("Bearer ")) return next();
  const s = await verifySession(h.slice(7));
  if (!s?.demo) return next();
  if (!demoEnabled()) return res.status(401).json({ error: "unauthenticated" });
  const path = req.path.replace(/\/+$/, "");
  if (ALLOWED.some(([m, re]) => m === req.method && re.test(path))) return next();
  return res.status(403).json({ error: "demo_read_only" });
}
