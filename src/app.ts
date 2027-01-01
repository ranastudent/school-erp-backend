import express from "express";
import cors from "cors";
import { ZodError } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "./lib/db.js";
import { HttpError } from "./lib/http.js";
import { authRouter } from "./routes/auth.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { publicRouter } from "./routes/public.js";
import { adminWebsiteRouter } from "./routes/admin-website.js";
import { academicsRouter } from "./routes/academics.js";
import { routineRouter } from "./routes/routine.js";
import { calendarRouter, publicCalendarRouter } from "./routes/calendar.js";
import { attendanceRouter } from "./routes/attendance.js";
import { feesRouter } from "./routes/fees.js";
import { examsRouter } from "./routes/exams.js";
import { leavesRouter } from "./routes/leaves.js";
import { noticesRouter } from "./routes/notices.js";
import { guardianRouter } from "./routes/guardian.js";
import { assistantRouter } from "./routes/assistant.js";
import { peopleRouter } from "./routes/people.js";
import { paymentsRouter } from "./routes/payments.js";
import { demoGuard } from "./lib/demo.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render sits behind one proxy: req.ip = client IP
  app.use(express.json({ limit: "1mb" }));

  const origins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  app.use(cors({ origin: origins.length ? origins : false }));
  app.use(demoGuard); // public demo accounts may only do a few safe writes

  app.get("/api/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ ok: true, db: "up", version: process.env.RENDER_GIT_COMMIT ?? "local" });
    } catch {
      res.status(503).json({ ok: false, db: "down" });
    }
  });

  // Public data for the website (no login).
  app.use("/api/public/calendar", publicCalendarRouter);
  app.use("/api/public", publicRouter);
  app.use("/api/admin", adminWebsiteRouter);
  app.use("/api/academics", academicsRouter);
  app.use("/api/people", peopleRouter);
  app.use("/api/routine", routineRouter);
  app.use("/api/calendar", calendarRouter);
  app.use("/api/attendance", attendanceRouter);
  app.use("/api/fees", feesRouter);
  app.use("/api/payments", paymentsRouter);
  app.use("/api/exams", examsRouter);
  app.use("/api/leaves", leavesRouter);
  app.use("/api/notices", noticesRouter);
  app.use("/api/guardian", guardianRouter);
  app.use("/api/assistant", assistantRouter);
  app.use("/api/auth", authRouter);
  app.use("/api/dashboard", dashboardRouter);

  app.use((_req, res) => res.status(404).json({ error: "not_found" }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, ...err.extra });
    if (err instanceof ZodError) return res.status(400).json({ error: "invalid_input" });
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2025") return res.status(404).json({ error: "not_found" });
      if (err.code === "P2002") return res.status(409).json({ error: "already_exists" });
      if (err.code === "P2003") return res.status(400).json({ error: "invalid_reference" });
    }
    // express.json() body parse errors
    if (typeof err === "object" && err && (err as { type?: string }).type === "entity.parse.failed") {
      return res.status(400).json({ error: "invalid_json" });
    }
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  });
  return app;
}
