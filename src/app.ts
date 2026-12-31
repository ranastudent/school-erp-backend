import express from "express";
import cors from "cors";
import { prisma } from "./lib/db.js";
import { authRouter } from "./routes/auth.js";
import { dashboardRouter } from "./routes/dashboard.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  const origins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  app.use(cors({ origin: origins.length ? origins : false }));

  app.get("/api/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ ok: true, db: "up", version: process.env.RENDER_GIT_COMMIT ?? "local" });
    } catch {
      res.status(503).json({ ok: false, db: "down" });
    }
  });

  // Public data for the website (no login).
  app.get("/api/public/institution", async (_req, res) => {
    const i = await prisma.institution.findFirst({
      select: { name: true, nameBn: true, eiin: true, address: true, phone: true, email: true },
    });
    res.json({ institution: i });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/dashboard", dashboardRouter);

  app.use((_req, res) => res.status(404).json({ error: "not_found" }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  });
  return app;
}
