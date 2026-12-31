import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { ROLE_HOME, type AppRole } from "../lib/rbac.js";
import { signSession, TOKEN_TTL_SEC } from "../lib/session.js";
import { audit, requireAuth } from "../middleware/auth.js";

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
  if (!user || !ok) return res.status(401).json({ error: "invalid_credentials" });

  const role = user.role as AppRole;
  const classTeacher = (user.teacher?.classTeacherOf.length ?? 0) > 0;
  const token = await signSession({ uid: user.id, role, name: user.name, classTeacher });
  await audit(user.id, "auth.login");
  res.json({
    token,
    expiresIn: TOKEN_TTL_SEC,
    user: { id: user.id, name: user.name, role, classTeacher, home: ROLE_HOME[role] },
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
