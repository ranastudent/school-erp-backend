// Small request helpers shared by all routers.
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "./db.js";

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    public extra?: Record<string, unknown>,
  ) {
    super(code);
  }
}

/** Parse with zod or throw a 400 `invalid_input` (with field issues). */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(400, "invalid_input", {
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}

/** Single-tenant for now: the first institution. Cached per process. */
let cachedInstitutionId: string | null = null;
export async function institutionId(): Promise<string> {
  if (cachedInstitutionId) return cachedInstitutionId;
  const i = await prisma.institution.findFirst({ select: { id: true }, orderBy: { createdAt: "asc" } });
  if (!i) throw new HttpError(503, "institution_not_configured");
  cachedInstitutionId = i.id;
  return i.id;
}

export async function currentYear() {
  const iid = await institutionId();
  const y =
    (await prisma.academicYear.findFirst({ where: { institutionId: iid, isCurrent: true } })) ??
    (await prisma.academicYear.findFirst({ where: { institutionId: iid }, orderBy: { startsOn: "desc" } }));
  if (!y) throw new HttpError(503, "academic_year_not_configured");
  return y;
}

/** `YYYY-MM-DD` → Date at UTC midnight. */
export const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD")
  .transform((s) => new Date(`${s}T00:00:00.000Z`))
  .refine((d) => !Number.isNaN(d.getTime()), "invalid date");

/** ISO date or datetime string → Date. */
export const isoDate = z
  .string()
  .min(10)
  .transform((s) => new Date(s))
  .refine((d) => !Number.isNaN(d.getTime()), "invalid date");

export const ymd = (d: Date) => d.toISOString().slice(0, 10);

export const idParam = (req: Request, name = "id") => String(req.params[name]);

export function notFound(res: Response, code = "not_found") {
  return res.status(404).json({ error: code });
}

/** Query-string pagination: ?page=1&pageSize=20 (max 100). */
export function paging(q: Request["query"]) {
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));
  return { skip: (page - 1) * pageSize, take: pageSize, page, pageSize };
}
