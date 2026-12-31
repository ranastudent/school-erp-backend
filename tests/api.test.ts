// Integration tests: real Express app + real (seeded) Postgres.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/db.js";

const app = createApp();
const PWD = process.env.SEED_DEMO_PASSWORD ?? "";

async function tokenFor(username: string) {
  const r = await request(app).post("/api/auth/login").send({ username, password: PWD });
  expect(r.status).toBe(200);
  return r.body.token as string;
}

afterAll(() => prisma.$disconnect());

describe("public endpoints", () => {
  it("health reports db up", async () => {
    const r = await request(app).get("/api/health");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, db: "up" });
  });

  it("institution info is public", async () => {
    const r = await request(app).get("/api/public/institution");
    expect(r.status).toBe(200);
    expect(r.body.institution.nameBn).toBeTruthy();
  });

  it("unknown route is 404 json", async () => {
    const r = await request(app).get("/api/nope");
    expect(r.status).toBe(404);
  });
});

describe("auth", () => {
  it("rejects a wrong password", async () => {
    const r = await request(app).post("/api/auth/login").send({ username: "student1", password: "wrong" });
    expect(r.status).toBe(401);
  });

  it("rejects malformed input", async () => {
    const r = await request(app).post("/api/auth/login").send({ username: "" });
    expect(r.status).toBe(400);
  });

  it("returns token, role and home", async () => {
    const r = await request(app).post("/api/auth/login").send({ username: "teacher1", password: PWD });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ role: "TEACHER", classTeacher: true, home: "/dashboard/teacher" });
    expect(r.body.token.split(".")).toHaveLength(3);
  });

  it("/me needs a token", async () => {
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
    const t = await tokenFor("student1");
    const r = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${t}`);
    expect(r.status).toBe(200);
    expect(r.body.user.username).toBe("student1");
  });
});

describe("dashboards are role-guarded", () => {
  const cases: [string, string][] = [
    ["admin", "admin"],
    ["headmaster", "headmaster"],
    ["teacher1", "teacher"],
    ["accountant", "accounts"],
    ["student1", "student"],
    ["guardian1", "guardian"],
  ];
  for (const [user, path] of cases) {
    it(`${user} can read /api/dashboard/${path}`, async () => {
      const t = await tokenFor(user);
      const r = await request(app).get(`/api/dashboard/${path}`).set("Authorization", `Bearer ${t}`);
      expect(r.status).toBe(200);
    });
  }

  it("student cannot read admin or headmaster data", async () => {
    const t = await tokenFor("student1");
    for (const p of ["admin", "headmaster", "accounts", "teacher"]) {
      const r = await request(app).get(`/api/dashboard/${p}`).set("Authorization", `Bearer ${t}`);
      expect(r.status).toBe(403);
    }
  });

  it("no token is 401", async () => {
    expect((await request(app).get("/api/dashboard/student")).status).toBe(401);
  });

  it("student sees only own profile", async () => {
    const t = await tokenFor("student1");
    const r = await request(app).get("/api/dashboard/student").set("Authorization", `Bearer ${t}`);
    expect(r.body).toMatchObject({ studentNo: "S2027001", className: "Class 9", roll: 1 });
  });

  it("class teacher sees their section", async () => {
    const t = await tokenFor("teacher1");
    const r = await request(app).get("/api/dashboard/teacher").set("Authorization", `Bearer ${t}`);
    expect(r.body.classTeacherOf[0]).toMatchObject({ className: "Class 9", section: "A" });
  });

  it("guardian sees both children", async () => {
    const t = await tokenFor("guardian1");
    const r = await request(app).get("/api/dashboard/guardian").set("Authorization", `Bearer ${t}`);
    expect(r.body.children).toHaveLength(2);
  });
});
