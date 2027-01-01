// AI support assistant endpoints.
import { Router } from "express";
import { z } from "zod";
import { HttpError, idParam, parse } from "../lib/http.js";
import { assistantEngine, registerRoleModule, respond } from "../assistant/engine.js";
import { guardianModule, studentModule } from "../assistant/personal.js";
import { accountantModule, leaderModule, teacherModule, ticketScope } from "../assistant/staff.js";
import { prisma } from "../lib/db.js";
import { currentEnrollment, forbidden, guardianOf, studentOf } from "../lib/access.js";
import { audit, requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rate-limit.js";

export const assistantRouter = Router();

registerRoleModule("STUDENT", studentModule);
registerRoleModule("GUARDIAN", guardianModule);
registerRoleModule("TEACHER", teacherModule);
registerRoleModule("ACCOUNTANT", accountantModule);
registerRoleModule("HEADMASTER", leaderModule);
registerRoleModule("SUPER_ADMIN", leaderModule);

const chatSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) }))
    .max(12)
    .default([]),
  studentId: z.string().min(1).optional(),
  lang: z.enum(["bn", "en"]).default("bn"), // language of the answer text
});

assistantRouter.get("/status", (_req, res) => {
  res.json({ engine: assistantEngine() });
});

/** Website visitors (no login). */
assistantRouter.post("/public/chat", rateLimit({ windowMs: 10 * 60_000, max: 30, key: "assistant-public" }), async (req, res) => {
  const d = parse(chatSchema.omit({ studentId: true }), req.body);
  res.json({ reply: await respond(null, d.message, d.history, undefined, d.lang) });
});

/** Signed-in users: answers include their own records, under the same access rules as the API. */
assistantRouter.post("/chat", requireAuth, rateLimit({ windowMs: 10 * 60_000, max: 60, key: "assistant-user" }), async (req, res) => {
  const d = parse(chatSchema, req.body);
  res.json({ reply: await respond(req.session!, d.message, d.history, d.studentId, d.lang) });
});

// ---- Support tickets: questions the assistant hands over to a person ---------
const CATEGORIES = ["GENERAL", "FEES", "ACADEMIC", "ATTENDANCE", "LEAVE"] as const;

export const ticketView = (t: Awaited<ReturnType<typeof prisma.supportTicket.findFirstOrThrow>>) => ({
  id: t.id,
  category: t.category,
  subject: t.subject,
  message: t.message,
  status: t.status,
  reply: t.reply,
  repliedAt: t.repliedAt,
  studentId: t.studentId,
  createdAt: t.createdAt,
});

assistantRouter.post("/tickets", requireAuth, rateLimit({ windowMs: 60 * 60_000, max: 20, key: "ticket" }), async (req, res) => {
  const s = req.session!;
  const d = parse(
    z.object({
      subject: z.string().trim().min(2).max(150).default("সহায়কের মাধ্যমে প্রশ্ন"),
      message: z.string().trim().min(3).max(2000),
      category: z.enum(CATEGORIES).default("GENERAL"),
      studentId: z.string().min(1).optional(),
    }),
    req.body,
  );
  let studentId: string | null = null;
  if (s.role === "STUDENT") studentId = (await studentOf(s.uid)).id;
  if (s.role === "GUARDIAN") {
    const g = await guardianOf(s.uid);
    if (d.studentId && !g.children.some((c) => c.id === d.studentId)) throw forbidden();
    studentId = d.studentId ?? (g.children.length === 1 ? g.children[0].id : null);
  }
  let sectionId = studentId ? ((await currentEnrollment(studentId))?.sectionId ?? null) : null;
  if (!studentId && s.role === "GUARDIAN") {
    // No child picked: if all children share one section, that class teacher gets it; else HM/admin.
    const g = await guardianOf(s.uid);
    const secs = new Set((await Promise.all(g.children.map((c) => currentEnrollment(c.id)))).map((e) => e?.sectionId ?? null));
    if (secs.size === 1) sectionId = [...secs][0];
  }
  const t = await prisma.supportTicket.create({
    data: { userId: s.uid, role: s.role, studentId, sectionId, category: d.category, subject: d.subject, message: d.message },
  });
  await audit(s.uid, "assistant.ticket.create", "SupportTicket", t.id, { category: t.category });
  res.status(201).json({ ticket: ticketView(t) });
});

assistantRouter.get("/tickets/mine", requireAuth, async (req, res) => {
  const rows = await prisma.supportTicket.findMany({ where: { userId: req.session!.uid }, orderBy: { createdAt: "desc" }, take: 50 });
  res.json({ items: rows.map(ticketView) });
});


// ---- Staff inbox: HM/admin see all, accountant FEES, class teacher own sections --------
async function inboxScope(req: Parameters<Parameters<typeof assistantRouter.get>[1]>[0]) {
  const scope = await ticketScope(req.session!);
  if (!scope) throw forbidden();
  return scope;
}

async function inboxTicket(req: Parameters<typeof inboxScope>[0]) {
  const scope = await inboxScope(req);
  const t = await prisma.supportTicket.findFirst({ where: { AND: [scope, { id: idParam(req) }] } });
  if (!t) throw new HttpError(404, "ticket_not_found");
  return t;
}

assistantRouter.get("/tickets", requireAuth, async (req, res) => {
  const scope = await inboxScope(req);
  const { status } = parse(z.object({ status: z.enum(["OPEN", "ANSWERED", "CLOSED"]).optional() }), req.query);
  const rows = await prisma.supportTicket.findMany({
    where: { AND: [scope, status ? { status } : {}] },
    orderBy: [{ status: "asc" }, { createdAt: "asc" }],
    take: 100,
  });
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true } });
  const students = await prisma.student.findMany({
    where: { id: { in: rows.map((r) => r.studentId).filter((x): x is string => !!x) } },
    include: { user: { select: { name: true } } },
  });
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const studentName = new Map(students.map((x) => [x.id, `${x.user.name} (${x.studentNo})`]));
  res.json({
    items: rows.map((t) => ({
      ...ticketView(t),
      askedBy: { name: userName.get(t.userId) ?? "", role: t.role },
      student: t.studentId ? studentName.get(t.studentId) ?? null : null,
    })),
  });
});

assistantRouter.post("/tickets/:id/reply", requireAuth, async (req, res) => {
  const t = await inboxTicket(req);
  const { reply } = parse(z.object({ reply: z.string().trim().min(2).max(2000) }), req.body);
  if (t.status === "CLOSED") throw new HttpError(409, "ticket_closed");
  const u = await prisma.supportTicket.update({
    where: { id: t.id },
    data: { reply, status: "ANSWERED", repliedById: req.session!.uid, repliedAt: new Date() },
  });
  await audit(req.session!.uid, "assistant.ticket.reply", "SupportTicket", t.id);
  res.json({ ticket: ticketView(u) });
});

assistantRouter.post("/tickets/:id/close", requireAuth, async (req, res) => {
  const t = await inboxTicket(req);
  const u = await prisma.supportTicket.update({ where: { id: t.id }, data: { status: "CLOSED" } });
  await audit(req.session!.uid, "assistant.ticket.close", "SupportTicket", t.id);
  res.json({ ticket: ticketView(u) });
});

/** Usage by topic over the last 30 days (no message text is ever stored). */
assistantRouter.get("/usage", requireAuth, async (req, res) => {
  const s = req.session!;
  if (s.role !== "SUPER_ADMIN" && s.role !== "HEADMASTER") throw forbidden();
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [byTopic, byEngine, handovers, total] = await Promise.all([
    prisma.assistantLog.groupBy({ by: ["topic"], where: { createdAt: { gte: since } }, _count: true, orderBy: { _count: { topic: "desc" } } }),
    prisma.assistantLog.groupBy({ by: ["engine"], where: { createdAt: { gte: since } }, _count: true }),
    prisma.assistantLog.count({ where: { createdAt: { gte: since }, handover: true } }),
    prisma.assistantLog.count({ where: { createdAt: { gte: since } } }),
  ]);
  res.json({
    since,
    total,
    handovers,
    byTopic: byTopic.map((x) => ({ topic: x.topic, count: x._count })),
    byEngine: byEngine.map((x) => ({ engine: x.engine, count: x._count })),
  });
});
