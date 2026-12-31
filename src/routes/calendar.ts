// Academic calendar: holidays, exams, events for an academic year.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { currentYear, dateOnly, HttpError, idParam, institutionId, parse, ymd } from "../lib/http.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";

export const calendarRouter = Router();
export const publicCalendarRouter = Router();

const TYPES = ["HOLIDAY", "EXAM", "EVENT", "MEETING", "OTHER"] as const;

async function resolveYear(name: unknown) {
  if (typeof name === "string" && name) {
    const y = await prisma.academicYear.findFirst({ where: { institutionId: await institutionId(), name } });
    if (!y) throw new HttpError(404, "academic_year_not_found");
    return y;
  }
  return currentYear();
}

type Ev = Awaited<ReturnType<typeof prisma.calendarEvent.findMany>>[number];
const view = (e: Ev) => ({
  id: e.id,
  title: e.title,
  description: e.description,
  type: e.type,
  startsOn: ymd(e.startsOn),
  endsOn: ymd(e.endsOn),
  isPublic: e.isPublic,
});

async function list(q: Record<string, unknown>, publicOnly: boolean) {
  const year = await resolveYear(q.year);
  const type = parse(z.enum(TYPES).optional(), q.type || undefined);
  const events = await prisma.calendarEvent.findMany({
    where: { academicYearId: year.id, ...(publicOnly ? { isPublic: true } : {}), ...(type ? { type } : {}) },
    orderBy: { startsOn: "asc" },
  });
  return { year: { id: year.id, name: year.name, startsOn: ymd(year.startsOn), endsOn: ymd(year.endsOn) }, events: events.map(view) };
}

publicCalendarRouter.get("/", async (req, res) => res.json(await list(req.query, true)));

calendarRouter.use(requireAuth);
calendarRouter.get("/", async (req, res) => res.json(await list(req.query, false)));

const base = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  type: z.enum(TYPES).default("EVENT"),
  startsOn: dateOnly,
  endsOn: dateOnly.optional(),
  isPublic: z.boolean().default(true),
  academicYearId: z.string().min(1).optional(),
});

calendarRouter.post("/", requirePermission("academics.manage"), async (req, res) => {
  const d = parse(base, req.body);
  const endsOn = d.endsOn ?? d.startsOn;
  if (endsOn < d.startsOn) throw new HttpError(400, "invalid_range");
  const yearId = d.academicYearId ?? (await currentYear()).id;
  const e = await prisma.calendarEvent.create({ data: { ...d, endsOn, academicYearId: yearId } });
  res.status(201).json({ event: view(e) });
});

calendarRouter.patch("/:id", requirePermission("academics.manage"), async (req, res) => {
  const d = parse(base.partial().extend({ type: z.enum(TYPES).optional(), isPublic: z.boolean().optional() }), req.body);
  const cur = await prisma.calendarEvent.findUnique({ where: { id: idParam(req) } });
  if (!cur) throw new HttpError(404, "not_found");
  if ((d.endsOn ?? cur.endsOn) < (d.startsOn ?? cur.startsOn)) throw new HttpError(400, "invalid_range");
  const e = await prisma.calendarEvent.update({ where: { id: cur.id }, data: d });
  res.json({ event: view(e) });
});

calendarRouter.delete("/:id", requirePermission("academics.manage"), async (req, res) => {
  await prisma.calendarEvent.delete({ where: { id: idParam(req) } });
  res.status(204).end();
});

/** True when the date falls inside a HOLIDAY event. */
export async function isHoliday(date: Date) {
  return (
    (await prisma.calendarEvent.count({
      where: { type: "HOLIDAY", startsOn: { lte: date }, endsOn: { gte: date } },
    })) > 0
  );
}
