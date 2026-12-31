import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/db.js";
import { can, type AppRole, type Permission } from "../lib/rbac.js";
import { verifySession, type SessionPayload } from "../lib/session.js";

declare module "express-serve-static-core" {
  interface Request {
    session?: SessionPayload;
  }
}

function bearer(req: Request): string | undefined {
  const h = req.header("authorization");
  return h?.startsWith("Bearer ") ? h.slice(7) : undefined;
}

/** 401 unless a valid token is present. */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const s = await verifySession(bearer(req));
  if (!s) return res.status(401).json({ error: "unauthenticated" });
  req.session = s;
  next();
}

/** 403 unless the signed-in user has one of the roles. Use after requireAuth. */
export function requireRole(...roles: AppRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.session || !roles.includes(req.session.role)) {
      return res.status(403).json({ error: "forbidden" });
    }
    next();
  };
}

export function requirePermission(p: Permission) {
  return (req: Request, res: Response, next: NextFunction) => {
    const s = req.session;
    if (!s || !can(s.role, p, s.classTeacher)) return res.status(403).json({ error: "forbidden" });
    next();
  };
}

export async function audit(
  userId: string | null,
  action: string,
  entity?: string,
  entityId?: string,
  detail?: Record<string, unknown>,
) {
  await prisma.auditLog.create({
    data: { userId, action, entity, entityId, detail: detail as object | undefined },
  });
}
