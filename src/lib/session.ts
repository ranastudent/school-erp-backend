// Signed access token (JWT, HS256). The frontend stores it in an httpOnly
// cookie and sends it back as `Authorization: Bearer <token>`.
import { SignJWT, jwtVerify } from "jose";
import type { AppRole } from "./rbac.js";

export const TOKEN_TTL_SEC = 60 * 60 * 8; // 8 hours

export type SessionPayload = {
  uid: string;
  role: AppRole;
  name: string;
  classTeacher?: boolean;
  demo?: boolean; // public demo account (see src/lib/demo.ts)
};

function secretKey(): Uint8Array {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("AUTH_SECRET must be set (32+ chars) in production");
    }
    return new TextEncoder().encode("dev-only-secret-change-me-dev-only-secret");
  }
  return new TextEncoder().encode(s);
}

export async function signSession(p: SessionPayload): Promise<string> {
  return new SignJWT({ ...p })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SEC}s`)
    .sign(secretKey());
}

export async function verifySession(token: string | undefined): Promise<SessionPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey());
    if (typeof payload.uid !== "string" || typeof payload.role !== "string") return null;
    return {
      uid: payload.uid,
      role: payload.role as AppRole,
      name: String(payload.name ?? ""),
      classTeacher: Boolean(payload.classTeacher),
      ...(payload.demo ? { demo: true } : {}),
    };
  } catch {
    return null;
  }
}
