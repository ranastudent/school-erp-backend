// Phase 6: leave, targeted notices, guardian portal, change password.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as, clearTokenCache, PWD } from "./helpers.js";
import { fixtures } from "./fixtures.js";
import request from "supertest";
import bcrypt from "bcryptjs";
import { app } from "./helpers.js";

let f: Awaited<ReturnType<typeof fixtures>>;
const hm = as("headmaster");
const anon = as(null);

beforeAll(async () => {
  f = await fixtures();
});
afterAll(async () => {
  // safety net: student2 always ends with the demo password
  await prisma.user.update({ where: { username: "student2" }, data: { passwordHash: await bcrypt.hash(PWD, 4) } });
  clearTokenCache();
  await prisma.leaveApplication.deleteMany({ where: { reason: { startsWith: "TEST" } } });
  await prisma.notice.deleteMany({ where: { title: { startsWith: "TEST" } } });
  await prisma.$disconnect();
});

describe("leave applications", () => {
  it("teacher applies; overlapping leave is rejected; headmaster approves", async () => {
    const t2 = as("teacher2");
    const a = await t2.post("/api/leaves", { type: "SICK", fromDate: "2027-03-02", toDate: "2027-03-04", reason: "TEST fever" });
    expect(a.status).toBe(201);
    expect(a.body.leave).toMatchObject({ days: 3, status: "PENDING", applicant: { role: "TEACHER" }, student: null });
    const dup = await t2.post("/api/leaves", { fromDate: "2027-03-04", toDate: "2027-03-05", reason: "TEST again" });
    expect(dup.body.error).toBe("overlapping_leave");
    expect((await t2.post("/api/leaves", { fromDate: "2027-03-10", toDate: "2027-03-01", reason: "TEST bad" })).body.error).toBe("invalid_range");

    // class teacher cannot decide staff leave; accountant cannot see the queue
    expect((await as("teacher1").post(`/api/leaves/${a.body.leave.id}/approve`)).status).toBe(403);
    expect((await as("accountant").get("/api/leaves")).status).toBe(403);
    const q = await hm.get("/api/leaves?status=PENDING&kind=staff");
    expect(q.body.items.some((l: { id: string }) => l.id === a.body.leave.id)).toBe(true);
    const ok = await hm.post(`/api/leaves/${a.body.leave.id}/approve`, { note: "Get well soon" });
    expect(ok.status).toBe(200);
    expect(ok.body.leave).toMatchObject({ status: "APPROVED", decisionNote: "Get well soon" });
    expect((await hm.post(`/api/leaves/${a.body.leave.id}/reject`)).body.error).toBe("already_decided");
    const mine = await t2.get("/api/leaves/mine");
    expect(mine.body.items.find((l: { id: string }) => l.id === a.body.leave.id).status).toBe("APPROVED");
  });

  it("student applies; class teacher of the section can decide; guardian applies for own child only", async () => {
    const s = await as("student1").post("/api/leaves", { fromDate: "2027-04-01", toDate: "2027-04-01", reason: "TEST dentist" });
    expect(s.status).toBe(201);
    expect(s.body.leave.student.id).toBe(f.student1.id);
    expect(s.body.leave.sectionId).toBe(f.nineA.id);

    const ctQueue = await as("teacher1").get("/api/leaves");
    expect(ctQueue.status).toBe(200);
    expect(ctQueue.body.items.every((l: { student: unknown }) => l.student !== null)).toBe(true);
    expect((await as("teacher2").get("/api/leaves")).status).toBe(403); // not a class teacher
    const r = await as("teacher1").post(`/api/leaves/${s.body.leave.id}/reject`, { note: "Exam day" });
    expect(r.body.leave.status).toBe("REJECTED");

    const g = await as("guardian1").post("/api/leaves", { fromDate: "2027-04-05", toDate: "2027-04-06", reason: "TEST family", studentId: f.student2.id });
    expect(g.status).toBe(201);
    expect(g.body.leave.student.id).toBe(f.student2.id);
    const other = await as("guardian1").post("/api/leaves", { fromDate: "2027-04-05", toDate: "2027-04-06", reason: "TEST x" });
    expect(other.status).toBe(403);
    // student2 sees the leave filed by the guardian
    const mine = await as("student2").get("/api/leaves/mine");
    expect(mine.body.items.some((l: { id: string }) => l.id === g.body.leave.id)).toBe(true);
    // only the applicant cancels
    expect((await as("student2").post(`/api/leaves/${g.body.leave.id}/cancel`)).status).toBe(403);
    expect((await as("guardian1").post(`/api/leaves/${g.body.leave.id}/cancel`)).body.leave.status).toBe("CANCELLED");
  });

  it("roles that cannot apply; no token", async () => {
    expect((await as("accountant").post("/api/leaves", { fromDate: "2027-04-01", toDate: "2027-04-01", reason: "TEST" })).status).toBe(403);
    expect((await hm.post("/api/leaves", { fromDate: "2027-04-01", toDate: "2027-04-01", reason: "TEST" })).status).toBe(403);
    expect((await anon.get("/api/leaves/mine")).status).toBe(401);
  });
});

describe("targeted notices", () => {
  it("feed respects audience roles and class", async () => {
    const eight = await hm.post("/api/admin/notices", {
      title: "TEST class 8 only",
      body: "x",
      isPublic: false,
      audience: ["STUDENT", "GUARDIAN"],
      classId: f.eightA.classId,
    });
    expect(eight.status).toBe(201);
    const titles = async (u: string) => (await as(u).get("/api/notices?pageSize=100")).body.notices.map((n: { title: string }) => n.title);

    const st = await titles("student1");
    expect(st).toContain("৯ম শ্রেণির অভিভাবক সভা");
    expect(st).not.toContain("শিক্ষক সভা");
    expect(st).not.toContain("TEST class 8 only");
    expect(st).toContain("২০২৭ শিক্ষাবর্ষের ক্লাস শুরু"); // audience [] = everyone

    const gd = await titles("guardian1");
    expect(gd).toContain("৯ম শ্রেণির অভিভাবক সভা");
    expect(gd).not.toContain("TEST class 8 only");

    const tc = await titles("teacher2");
    expect(tc).toContain("শিক্ষক সভা");
    expect(tc).not.toContain("৯ম শ্রেণির অভিভাবক সভা");

    expect((await as("student1").get(`/api/notices/${eight.body.notice.id}`)).status).toBe(404);
    expect((await as("admin").get("/api/notices")).status).toBe(200);
    expect((await anon.get("/api/notices")).status).toBe(401);
    // targeted, non-public notice is not on the website
    expect((await anon.get(`/api/public/notices/${eight.body.notice.id}`)).status).toBe(404);
  });

  it("only SUPER_ADMIN / HEADMASTER publish notices", async () => {
    expect((await as("teacher1").post("/api/admin/notices", { title: "TEST", body: "x" })).status).toBe(403);
    expect((await as("accountant").post("/api/admin/notices", { title: "TEST", body: "x" })).status).toBe(403);
  });
});

describe("guardian portal", () => {
  it("lists children with profile, dues and attendance summary", async () => {
    const r = await as("guardian1").get("/api/guardian/children");
    expect(r.status).toBe(200);
    expect(r.body.children).toHaveLength(2);
    const c2 = r.body.children.find((c: { id: string }) => c.id === f.student2.id);
    expect(c2).toMatchObject({ className: "Class 9", section: "A", roll: 2, classTeacher: { name: expect.any(String) } });
    expect(c2.due).toBeGreaterThan(0);
    expect(c2.attendance).toHaveProperty("percent");
  });

  it("per-child endpoints", async () => {
    const g = as("guardian1");
    const id = f.student1.id;
    expect((await g.get(`/api/guardian/children/${id}`)).body.child.id).toBe(id);
    expect((await g.get(`/api/guardian/children/${id}/attendance`)).body.studentId).toBe(id);
    expect((await g.get(`/api/guardian/children/${id}/fees`)).body.totals).toHaveProperty("due");
    const res = await g.get(`/api/guardian/children/${f.student2.id}/results`);
    expect(res.body.locked).toBe(true);
    expect(res.body.exams.some((e: { resultPublished: boolean }) => e.resultPublished)).toBe(true);
    expect((await g.get(`/api/guardian/children/${id}/routine`)).body.slots.length).toBeGreaterThan(0);
  });

  it("someone else's child is forbidden; other roles cannot use the portal", async () => {
    const outsider = await prisma.student.create({
      data: {
        studentNo: `TSTG${Date.now()}`,
        user: { create: { username: `tstg${Date.now()}`, name: "x", role: "STUDENT", passwordHash: "x", institutionId: (await prisma.institution.findFirstOrThrow()).id } },
      },
    });
    expect((await as("guardian1").get(`/api/guardian/children/${outsider.id}`)).status).toBe(403);
    expect((await as("guardian1").get(`/api/guardian/children/${outsider.id}/fees`)).status).toBe(403);
    expect((await as("guardian1").get(`/api/guardian/children/nope`)).status).toBe(404);
    await prisma.user.delete({ where: { id: outsider.userId } });
    expect((await as("student1").get("/api/guardian/children")).status).toBe(403);
    expect((await hm.get("/api/guardian/children")).status).toBe(403);
    expect((await anon.get("/api/guardian/children")).status).toBe(401);
  });
});

describe("change password", () => {
  it("validates, changes, and the old password stops working", async () => {
    const s2 = as("student2");
    expect((await s2.post("/api/auth/change-password", { currentPassword: "wrong", newPassword: "newpassword123" })).body.error).toBe(
      "invalid_current_password",
    );
    expect((await s2.post("/api/auth/change-password", { currentPassword: PWD, newPassword: "short" })).status).toBe(400);
    expect((await s2.post("/api/auth/change-password", { currentPassword: PWD, newPassword: PWD })).body.error).toBe("same_password");
    const ok = await s2.post("/api/auth/change-password", { currentPassword: PWD, newPassword: "newpassword123" });
    expect(ok.status).toBe(200);
    const login = (password: string) => request(app).post("/api/auth/login").send({ username: "student2", password });
    expect((await login(PWD)).status).toBe(401);
    expect((await login("newpassword123")).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "auth.change_password" } })).toBeGreaterThan(0);

    // restore for other tests, using a token issued for the new password
    const t = (await login("newpassword123")).body.token;
    const back = await request(app)
      .post("/api/auth/change-password")
      .set("Authorization", `Bearer ${t}`)
      .send({ currentPassword: "newpassword123", newPassword: PWD });
    expect(back.status).toBe(200);
    expect((await login(PWD)).status).toBe(200);
  });

  it("needs a token", async () => {
    expect((await anon.post("/api/auth/change-password", { currentPassword: "a", newPassword: "bbbbbbbb" })).status).toBe(401);
  });
});
