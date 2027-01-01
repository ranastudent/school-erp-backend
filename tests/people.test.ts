// Adding students, guardians and teachers; CSV import; password reset; promotion.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/lib/db.js";
import { DEMO_PASSWORD } from "../src/lib/demo.js";
import { app, as, tokenFor } from "./helpers.js";
import { fixtures } from "./fixtures.js";

let f: Awaited<ReturnType<typeof fixtures>>;
const hm = as("headmaster");
const admin = as("admin");
const P1 = "01999000001";
const P2 = "01999000002";

async function cleanup() {
  const users = await prisma.user.findMany({
    where: { OR: [{ name: { startsWith: "TEST" } }, { phone: { in: [P1, P2] } }] },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.enrollment.deleteMany({ where: { student: { userId: { in: ids } } } });
  await prisma.student.deleteMany({ where: { userId: { in: ids } } });
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.academicYear.deleteMany({ where: { name: "TEST2099" } });
}

beforeAll(async () => {
  f = await fixtures();
  await cleanup();
});
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("who may manage people", () => {
  it("only admin and headmaster", async () => {
    for (const u of ["teacher1", "accountant", "student1", "guardian1"]) {
      expect((await as(u).get("/api/people/students")).status).toBe(403);
    }
    expect((await as(null).get("/api/people/teachers")).status).toBe(401);
    expect((await admin.get("/api/people/teachers")).status).toBe(200);
  });
});

describe("students", () => {
  it("adds one student with a new guardian; both get one-time passwords and can sign in", async () => {
    const r = await hm.post("/api/people/students", {
      name: "TEST Nadia",
      sectionId: f.nineA.id,
      gender: "মেয়ে",
      dob: "2013-05-01",
      guardian: { name: "TEST Guardian One", phone: "01999-000001" },
    });
    expect(r.status).toBe(201);
    expect(r.body.student).toMatchObject({ name: "TEST Nadia", className: "Class 9", sectionName: "A" });
    expect(r.body.student.studentNo).toMatch(/^S2027\d{3,}$/);
    expect(r.body.student.roll).toBeGreaterThan(0);
    const roles = r.body.credentials.map((c: { role: string }) => c.role).sort();
    expect(roles).toEqual(["GUARDIAN", "STUDENT"]);

    const sc = r.body.credentials.find((c: { role: string }) => c.role === "STUDENT");
    const login = await request(app).post("/api/auth/login").send({ username: sc.username, password: sc.password });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ role: "STUDENT", mustChangePwd: true });

    const st = await prisma.student.findUniqueOrThrow({ where: { studentNo: r.body.student.studentNo }, include: { guardian: { include: { user: true } } } });
    expect(st.gender).toBe("Female");
    expect(st.guardian?.user.phone).toBe(P1);
  });

  it("a second child with the same guardian phone joins the existing guardian", async () => {
    const r = await hm.post("/api/people/students", { name: "TEST Sibling", sectionId: f.eightA.id, guardian: { phone: P1 } });
    expect(r.status).toBe(201);
    expect(r.body.credentials.map((c: { role: string }) => c.role)).toEqual(["STUDENT"]);
    const g = await prisma.guardian.findFirstOrThrow({ where: { user: { phone: P1 } }, include: { children: true } });
    expect(g.children).toHaveLength(2);
  });

  it("rejects a taken roll and an unknown section", async () => {
    const taken = await prisma.enrollment.findFirstOrThrow({ where: { sectionId: f.nineA.id } });
    const r = await hm.post("/api/people/students", { name: "TEST Clash", sectionId: f.nineA.id, roll: taken.roll });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("roll_taken");
    expect((await hm.post("/api/people/students", { name: "TEST Nowhere", sectionId: "nope" })).body.error).toBe("unknown_section");
  });

  it("previews a CSV list with per-row errors, then imports it in one go", async () => {
    const rows = [
      { name: "TEST Import A", class: "9", section: "A", guardianName: "TEST Guardian Two", guardianPhone: P2 },
      { name: "TEST Import B", class: "Class 9", section: "a", roll: "77", guardianPhone: P2 },
      { name: "TEST Import C", class: "Class 42", section: "A" },
      { name: "TEST Import D", class: "9", section: "A", roll: "77" },
      { name: "", class: "9", section: "A" },
      { name: "TEST Import E", class: "9", section: "A", dob: "31-12-2012", guardianPhone: "12" },
    ];
    const pv = await hm.post("/api/people/students/import/preview", { rows });
    expect(pv.status).toBe(200);
    expect(pv.body).toMatchObject({ valid: 2, invalid: 4 });
    const errs = pv.body.rows.map((r: { errors: string[] }) => r.errors);
    expect(errs[0]).toEqual([]);
    expect(errs[2]).toContain("unknown_section");
    expect(errs[3]).toContain("roll_taken"); // 77 claimed by row 2
    expect(errs[4]).toContain("name_required");
    expect(errs[5]).toEqual(expect.arrayContaining(["invalid_phone"]));

    const bad = await hm.post("/api/people/students/import", { rows });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("import_has_errors");
    expect(await prisma.user.count({ where: { name: { startsWith: "TEST Import" } } })).toBe(0);

    const ok = await hm.post("/api/people/students/import", { rows: rows.slice(0, 2) });
    expect(ok.status).toBe(201);
    expect(ok.body.created).toHaveLength(2);
    expect(ok.body.created[1].roll).toBe(77);
    // one guardian account for the two rows that share a phone
    expect(ok.body.credentials.filter((c: { role: string }) => c.role === "GUARDIAN")).toHaveLength(1);
    expect(ok.body.credentials).toHaveLength(3);
  });

  it("lists by section, moves a student, resets a password and deactivates", async () => {
    const list = await hm.get(`/api/people/students?sectionId=${f.nineA.id}&q=TEST`);
    expect(list.status).toBe(200);
    const nadia = list.body.items.find((s: { name: string }) => s.name === "TEST Nadia");
    expect(nadia).toMatchObject({ pendingFirstLogin: true, enrollment: { className: "Class 9" }, guardian: { phone: P1 } });

    const mv = await hm.patch(`/api/people/students/${nadia.id}`, { sectionId: f.eightA.id });
    expect(mv.status).toBe(200);
    const e = await prisma.enrollment.findFirstOrThrow({ where: { studentId: nadia.id } });
    expect(e.sectionId).toBe(f.eightA.id);

    const rp = await admin.post(`/api/people/users/${nadia.userId}/reset-password`);
    expect(rp.status).toBe(200);
    const { username, password } = rp.body.credentials[0];
    expect((await request(app).post("/api/auth/login").send({ username, password })).status).toBe(200);

    expect((await hm.patch(`/api/people/students/${nadia.id}`, { isActive: false })).status).toBe(200);
    expect((await request(app).post("/api/auth/login").send({ username, password })).status).toBe(401);
    const inactive = await hm.get("/api/people/students?status=inactive&q=TEST Nadia");
    expect(inactive.body.items).toHaveLength(1);
  });

  it("refuses to reset admin or demo passwords", async () => {
    const hmUser = await prisma.user.findUniqueOrThrow({ where: { username: "admin" } });
    expect((await hm.post(`/api/people/users/${hmUser.id}/reset-password`)).status).toBe(403);
    const demo = await prisma.user.findFirst({ where: { isDemo: true, role: "STUDENT" } });
    if (demo) expect((await admin.post(`/api/people/users/${demo.id}/reset-password`)).body.error).toBe("demo_account");
  });

  it("promotes a section into next year's section, keeping roll order", async () => {
    const iid = (await prisma.institution.findFirstOrThrow()).id;
    const next = await prisma.academicYear.create({
      data: { institutionId: iid, name: "TEST2099", startsOn: new Date("2099-01-01"), endsOn: new Date("2099-12-31") },
    });
    const before = await prisma.enrollment.findMany({
      where: { sectionId: f.eightA.id, academicYear: { isCurrent: true }, student: { user: { isActive: true } } },
      orderBy: { roll: "asc" },
    });
    const skip = before[0].studentId;
    const r = await hm.post("/api/people/promote", { fromSectionId: f.eightA.id, toSectionId: f.nineA.id, toYearId: next.id, exclude: [skip] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ promoted: before.length - 1, skipped: 1 });
    const after = await prisma.enrollment.findMany({ where: { academicYearId: next.id }, orderBy: { roll: "asc" } });
    expect(after.map((e) => e.studentId)).toEqual(before.slice(1).map((e) => e.studentId));
    expect(after[0].roll).toBe(1);
    // running it again skips everyone already moved
    const again = await hm.post("/api/people/promote", { fromSectionId: f.eightA.id, toSectionId: f.nineA.id, toYearId: next.id });
    expect(again.body.promoted).toBe(1);
    await prisma.enrollment.deleteMany({ where: { academicYearId: next.id } });
  });
});

describe("teachers", () => {
  it("adds a teacher who can sign in, edits and deactivates them", async () => {
    const r = await admin.post("/api/people/teachers", { name: "TEST Teacher", designation: "সহকারী শিক্ষক", qualification: "বিএসসি", phone: "01999000003" });
    expect(r.status).toBe(201);
    const c = r.body.credentials[0];
    expect(c.username).toMatch(/^t2027\d{3,}$/);
    const login = await request(app).post("/api/auth/login").send({ username: c.username, password: c.password });
    expect(login.body.user).toMatchObject({ role: "TEACHER", mustChangePwd: true });

    expect((await admin.post("/api/people/teachers", { name: "TEST Dup", designation: "x", qualification: "y", phone: "01999000003" })).body.error).toBe("phone_in_use");

    const list = await hm.get("/api/people/teachers");
    const t = list.body.items.find((x: { name: string }) => x.name === "TEST Teacher");
    expect(t).toMatchObject({ pendingFirstLogin: true, isActive: true });
    expect((await hm.patch(`/api/people/teachers/${t.id}`, { isActive: false })).status).toBe(200);
    const row = await prisma.teacher.findUniqueOrThrow({ where: { id: t.id }, include: { user: true } });
    expect(row.user.isActive).toBe(false);
    expect(row.showOnWebsite).toBe(false);
  });
});

describe("demo accounts", () => {
  it("may preview a class list but not save one", async () => {
    const tok = await tokenFor("demo.headmaster", DEMO_PASSWORD);
    const rows = [{ name: "TEST Demo", class: "9", section: "A" }];
    const pv = await request(app).post("/api/people/students/import/preview").set("Authorization", `Bearer ${tok}`).send({ rows });
    expect(pv.status).toBe(200);
    const save = await request(app).post("/api/people/students/import").set("Authorization", `Bearer ${tok}`).send({ rows });
    expect(save.body.error).toBe("demo_read_only");
  });
});
