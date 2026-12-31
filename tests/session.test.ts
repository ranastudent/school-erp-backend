import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "../src/lib/session.js";

describe("session token", () => {
  it("round-trips a payload", async () => {
    const t = await signSession({ uid: "u1", role: "TEACHER", name: "X", classTeacher: true });
    const p = await verifySession(t);
    expect(p).toMatchObject({ uid: "u1", role: "TEACHER", classTeacher: true });
  });

  it("rejects a tampered token", async () => {
    const t = await signSession({ uid: "u1", role: "STUDENT", name: "X" });
    const parts = t.split(".");
    const forged = Buffer.from(JSON.stringify({ uid: "u1", role: "SUPER_ADMIN", name: "X" })).toString("base64url");
    expect(await verifySession(`${parts[0]}.${forged}.${parts[2]}`)).toBeNull();
  });

  it("rejects missing or garbage tokens", async () => {
    expect(await verifySession(undefined)).toBeNull();
    expect(await verifySession("not-a-jwt")).toBeNull();
  });
});
