// AI support assistant endpoints.
import { Router } from "express";
import { z } from "zod";
import { parse } from "../lib/http.js";
import { assistantEngine, registerRoleModule, respond } from "../assistant/engine.js";
import { guardianModule, studentModule } from "../assistant/personal.js";
import { prisma } from "../lib/db.js";

import { currentEnrollment, forbidden, guardianOf, studentOf } from "../lib/access.js";
import { audit, requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rate-limit.js";

export const assistantRouter = Router();

registerRoleModule("STUDENT", studentModule);
registerRoleModule("GUARDIAN", guardianModule);

const chatSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) }))
    .max(12)
    .default([]),
  studentId: z.string().min(1).optional(),
});

assistantRouter.get("/status", (_req, res) => {
  res.json({ engine: assistantEngine() });
});

/** Website visitors (no login). */
assistantRouter.post("/public/chat", rateLimit({ windowMs: 10 * 60_000, max: 30, key: "assistant-public" }), async (req, res) => {
  const d = parse(chatSchema.omit({ studentId: true }), req.body);
  res.json({ reply: await respond(null, d.message, d.history) });
});

/** Signed-in users: answers include their own records, under the same access rules as the API. */
assistantRouter.post("/chat", requireAuth, rateLimit({ windowMs: 10 * 60_000, max: 60, key: "assistant-user" }), async (req, res) => {
  const d = parse(chatSchema, req.body);
  res.json({ reply: await respond(req.session!, d.message, d.history, d.studentId) });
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
  const sectionId = studentId ? ((await currentEnrollment(studentId))?.sectionId ?? null) : null;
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

