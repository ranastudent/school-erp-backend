import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { ROLE_HOME, type AppRole } from "../lib/rbac.js";
import { signSession, TOKEN_TTL_SEC } from "../lib/session.js";
import { audit, requireAuth } from "../middleware/auth.js";
import { demoEnabled } from "../lib/demo.js";
import { revertDemoPayments } from "./payments.js";

export const authRouter = Router();

const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
});

authRouter.post("/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_input" });

  const user = await prisma.user.findUnique({
    where: { username: parsed.data.username },
    include: { teacher: { include: { classTeacherOf: { select: { id: true } } } } },
  });
  const ok = user && user.isActive && (await bcrypt.compare(parsed.data.password, user.passwordHash));
  if (!user || !ok || (user.isDemo && !demoEnabled())) return res.status(401).json({ error: "invalid_credentials" });

  const role = user.role as AppRole;
  const classTeacher = (user.teacher?.classTeacherOf.length ?? 0) > 0;
  if (user.isDemo) await revertDemoPayments().catch(() => undefined);
  const token = await signSession({ uid: user.id, role, name: user.name, classTeacher, ...(user.isDemo ? { demo: true } : {}) });
  await audit(user.id, "auth.login");
  res.json({
    token,
    expiresIn: TOKEN_TTL_SEC,
    user: { id: user.id, name: user.name, role, classTeacher, home: ROLE_HOME[role], mustChangePwd: user.mustChangePwd, demo: user.isDemo },
  });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const s = req.session!;
  const user = await prisma.user.findUnique({
    where: { id: s.uid },
    select: { id: true, name: true, role: true, username: true, phone: true, email: true },
  });
  if (!user) return res.status(401).json({ error: "unauthenticated" });
  res.json({ user: { ...user, classTeacher: Boolean(s.classTeacher) } });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

authRouter.post("/change-password", requireAuth, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_input" });
  const { currentPassword, newPassword } = parsed.data;
  const user = await prisma.user.findUnique({ where: { id: req.session!.uid } });
  if (!user || !user.isActive) return res.status(401).json({ error: "unauthenticated" });
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    return res.status(400).json({ error: "invalid_current_password" });
  }
  if (currentPassword === newPassword) return res.status(400).json({ error: "same_password" });
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(newPassword, 10), mustChangePwd: false },
  });
  await audit(user.id, "auth.change_password");
  res.json({ ok: true });
});
