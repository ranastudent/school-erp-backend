// AI support assistant endpoints.
import { Router } from "express";
import { z } from "zod";
import { parse } from "../lib/http.js";
import { assistantEngine, respond } from "../assistant/engine.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rate-limit.js";

export const assistantRouter = Router();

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
