// Phase 2: public website content + admin CRUD.
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";

afterAll(() => prisma.$disconnect());

const anon = as(null);

describe("public website (no login)", () => {
  it("institution includes about text", async () => {
    const r = await anon.get("/api/public/institution");
    expect(r.status).toBe(200);
    expect(r.body.institution.aboutBn).toBeTruthy();
    expect(r.body.institution.id).toBeUndefined();
  });

  it("teachers list has qualifications and no private fields", async () => {
    const r = await anon.get("/api/public/teachers");
    expect(r.status).toBe(200);
    expect(r.body.teachers.length).toBeGreaterThanOrEqual(2);
    const t = r.body.teachers[0];
    expect(t.qualification).toBeTruthy();
    expect(t.userId).toBeUndefined();
    expect(t.phone).toBeUndefined();
  });

  it("classes with sections", async () => {
    const r = await anon.get("/api/public/classes");
    expect(r.status).toBe(200);
    const nine = r.body.classes.find((c: { name: string }) => c.name === "Class 9");
    expect(nine.sections[0]).toMatchObject({ name: "A", classTeacher: expect.any(String) });
  });

  it("notices list and detail", async () => {
    const r = await anon.get("/api/public/notices");
    expect(r.status).toBe(200);
    expect(r.body.total).toBeGreaterThanOrEqual(2);
    expect(r.body.notices[0].pinned).toBe(true);
    const d = await anon.get(`/api/public/notices/${r.body.notices[0].id}`);
    expect(d.status).toBe(200);
    expect((await anon.get("/api/public/notices/nope")).status).toBe(404);
  });

  it("results summary with pass rate", async () => {
    const r = await anon.get("/api/public/results");
    expect(r.status).toBe(200);
    expect(r.body.results[0]).toMatchObject({ examName: "SSC", passRate: expect.any(Number) });
  });

  it("admission and gallery", async () => {
    const a = await anon.get("/api/public/admission");
    expect(a.status).toBe(200);
    expect(a.body.admissions.length).toBeGreaterThan(0);
    const g = await anon.get("/api/public/gallery");
    expect(g.status).toBe(200);
    expect(g.body.items.length).toBeGreaterThan(0);
    expect(g.body.albums.length).toBeGreaterThan(0);
  });

  it("inquiry form stores a valid submission and rejects bad input", async () => {
    const ok = await anon.post("/api/public/inquiries", {
      name: "Test Parent",
      phone: "01711-111111",
      subject: "Admission",
      message: "When does admission close?",
    });
    expect(ok.status).toBe(201);
    const row = await prisma.inquiry.findUnique({ where: { id: ok.body.inquiry.id } });
    expect(row?.status).toBe("NEW");
    await prisma.inquiry.delete({ where: { id: ok.body.inquiry.id } });

    const bad = await anon.post("/api/public/inquiries", { name: "x", phone: "abc", subject: "", message: "" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_input");

    const bot = await anon.post("/api/public/inquiries", {
      name: "Bot",
      phone: "01711111111",
      subject: "Spam",
      message: "Buy now buy now",
      website: "http://spam",
    });
    expect(bot.status).toBe(400);
  });
});

describe("admin website CRUD", () => {
  it("headmaster creates, updates and deletes a notice", async () => {
    const hm = as("headmaster");
    const c = await hm.post("/api/admin/notices", { title: "Test notice", body: "Body", isPublic: false });
    expect(c.status).toBe(201);
    const id = c.body.notice.id;
    // private notice is not on the website
    expect((await anon.get(`/api/public/notices/${id}`)).status).toBe(404);
    const u = await hm.patch(`/api/admin/notices/${id}`, { isPublic: true });
    expect(u.status).toBe(200);
    expect((await anon.get(`/api/public/notices/${id}`)).status).toBe(200);
    expect((await hm.del(`/api/admin/notices/${id}`)).status).toBe(204);
    expect((await hm.get(`/api/admin/notices/${id}`)).status).toBe(404);
  });

  it("admin manages results, admission and gallery", async () => {
    const ad = as("admin");
    const r = await ad.post("/api/admin/results", { year: 2001, examName: "TEST", appeared: 10, passed: 9, gpa5: 1 });
    expect(r.status).toBe(201);
    const dup = await ad.post("/api/admin/results", { year: 2001, examName: "TEST", appeared: 10, passed: 9 });
    expect(dup.status).toBe(409);
    const bad = await ad.post("/api/admin/results", { year: 2002, examName: "TEST", appeared: 5, passed: 9 });
    expect(bad.status).toBe(400);
    expect((await ad.del(`/api/admin/results/${r.body.result.id}`)).status).toBe(204);

    const a = await ad.post("/api/admin/admission", {
      title: "Test admission",
      session: "2028",
      classes: "Class 6",
      description: "Desc",
      isOpen: false,
    });
    expect(a.status).toBe(201);
    expect((await ad.del(`/api/admin/admission/${a.body.admission.id}`)).status).toBe(204);

    const g = await ad.post("/api/admin/gallery", { title: "Pic", imageUrl: "javascript:alert(1)" });
    expect(g.status).toBe(400);
    const g2 = await ad.post("/api/admin/gallery", { title: "Pic", imageUrl: "https://example.com/a.jpg" });
    expect(g2.status).toBe(201);
    expect((await ad.del(`/api/admin/gallery/${g2.body.item.id}`)).status).toBe(204);
  });

  it("admin updates institution profile and teacher website info", async () => {
    const ad = as("admin");
    const before = await anon.get("/api/public/institution");
    const r = await ad.put("/api/admin/institution", { mission: "Test mission" });
    expect(r.status).toBe(200);
    expect((await anon.get("/api/public/institution")).body.institution.mission).toBe("Test mission");
    await ad.put("/api/admin/institution", { mission: before.body.institution.mission });

    const list = await ad.get("/api/admin/teachers");
    expect(list.status).toBe(200);
    const t = list.body.teachers[0];
    const u = await ad.patch(`/api/admin/teachers/${t.id}`, { bio: "Loves maths" });
    expect(u.status).toBe(200);
    expect(u.body.teacher.bio).toBe("Loves maths");
    await ad.patch(`/api/admin/teachers/${t.id}`, { bio: t.bio });
  });

  it("headmaster reads and resolves inquiries", async () => {
    const q = await anon.post("/api/public/inquiries", {
      name: "Parent Two",
      phone: "01722222222",
      subject: "Fees",
      message: "What is the monthly fee?",
    });
    const hm = as("headmaster");
    const list = await hm.get("/api/admin/inquiries?status=NEW");
    expect(list.status).toBe(200);
    expect(list.body.items.some((i: { id: string }) => i.id === q.body.inquiry.id)).toBe(true);
    const u = await hm.patch(`/api/admin/inquiries/${q.body.inquiry.id}`, { status: "RESOLVED", note: "Called back" });
    expect(u.body.inquiry.status).toBe("RESOLVED");
    expect((await hm.del(`/api/admin/inquiries/${q.body.inquiry.id}`)).status).toBe(204);
  });

  it("other roles are forbidden and no token is 401", async () => {
    for (const user of ["teacher1", "accountant", "student1", "guardian1"]) {
      const c = as(user);
      expect((await c.post("/api/admin/notices", { title: "x", body: "y" })).status).toBe(403);
      expect((await c.get("/api/admin/inquiries")).status).toBe(403);
      expect((await c.put("/api/admin/institution", { mission: "hack" })).status).toBe(403);
      expect((await c.post("/api/admin/gallery", { title: "x", imageUrl: "/a.jpg" })).status).toBe(403);
    }
    expect((await anon.get("/api/admin/notices")).status).toBe(401);
    expect((await anon.post("/api/admin/results", {})).status).toBe(401);
  });
});
