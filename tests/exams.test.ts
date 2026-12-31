// Phase 5: exams, marks workflow, GPA, admit card, marksheet and the dues lock.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";
import { fixtures } from "./fixtures.js";

let f: Awaited<ReturnType<typeof fixtures>>;
let examId = "";
const sub = (code: string) => f.subjects.find((s) => s.code === code)!.id;
const hm = as("headmaster");
const t1 = as("teacher1"); // class teacher of 9-A; teaches BAN, MATH
const t2 = as("teacher2"); // teaches ENG, SCI in 9-A
const anon = as(null);

beforeAll(async () => {
  f = await fixtures();
});
afterAll(async () => {
  await prisma.exam.deleteMany({ where: { name: { startsWith: "TEST " } } });
  await prisma.$disconnect();
});

const marksPath = (code: string) => `/api/exams/${examId}/sections/${f.nineA.id}/subjects/${sub(code)}/marks`;
const sectionPath = (action = "") => `/api/exams/${examId}/sections/${f.nineA.id}${action}`;

describe("exam setup", () => {
  it("headmaster creates an exam; teacher cannot", async () => {
    const r = await hm.post("/api/exams", { name: `TEST Annual ${Date.now()}`, startsOn: "2027-11-15", endsOn: "2027-11-30" });
    expect(r.status).toBe(201);
    expect(r.body.exam).toMatchObject({ fullMarks: 100, passMarks: 33 });
    examId = r.body.exam.id;
    expect((await t1.post("/api/exams", { name: "x", startsOn: "2027-01-01", endsOn: "2027-01-02" })).status).toBe(403);
    expect((await hm.post("/api/exams", { name: "TEST bad", startsOn: "2027-02-01", endsOn: "2027-01-01" })).status).toBe(400);
    const list = await as("student1").get("/api/exams");
    expect(list.body.exams.some((e: { id: string }) => e.id === examId)).toBe(true);
    expect((await anon.get("/api/exams")).status).toBe(401);
  });
});

describe("marks entry → verify → publish", () => {
  it("only the assigned subject teacher enters marks", async () => {
    const body = {
      marks: [
        { studentId: f.student1.id, marks: 85 },
        { studentId: f.student2.id, marks: 30 },
      ],
    };
    expect((await t2.put(marksPath("BAN"), body)).status).toBe(403);
    expect((await hm.put(marksPath("BAN"), body)).status).toBe(403);
    expect((await as("student1").put(marksPath("BAN"), body)).status).toBe(403);
    const ok = await t1.put(marksPath("BAN"), body);
    expect(ok.status).toBe(200);
    expect(ok.body.saved).toBe(2);
    const over = await t1.put(marksPath("MATH"), { marks: [{ studentId: f.student1.id, marks: 101 }] });
    expect(over.body.error).toBe("marks_exceed_full_marks");
    const outsider = await prisma.student.create({
      data: { studentNo: `TST${Date.now()}`, user: { create: { username: `tst${Date.now()}`, name: "x", role: "STUDENT", passwordHash: "x", institutionId: (await prisma.institution.findFirstOrThrow()).id } } },
    });
    const o = await t1.put(marksPath("MATH"), { marks: [{ studentId: outsider.id, marks: 50 }] });
    expect(o.body.error).toBe("student_not_in_section");
    await prisma.user.delete({ where: { id: outsider.userId } });
  });

  it("subject teacher reads own roster; class teacher reads any subject; others no", async () => {
    const r = await t1.get(marksPath("BAN"));
    expect(r.status).toBe(200);
    expect(r.body.students.map((s: { marks: number }) => s.marks)).toEqual([85, 30]);
    expect(r.body.editable).toBe(true);
    expect((await t1.get(marksPath("ENG"))).status).toBe(200); // class teacher
    expect((await t2.get(marksPath("BAN"))).status).toBe(403);
    expect((await as("accountant").get(marksPath("BAN"))).status).toBe(403);
  });

  it("verify needs complete marks and the class teacher", async () => {
    const inc = await t1.post(sectionPath("/verify"));
    expect(inc.status).toBe(409);
    expect(inc.body.error).toBe("marks_incomplete");
    expect(inc.body.missing.map((m: { code: string }) => m.code).sort()).toEqual(["ENG", "MATH", "SCI"]);

    await t1.put(marksPath("MATH"), { marks: [{ studentId: f.student1.id, marks: 72 }, { studentId: f.student2.id, marks: 55 }] });
    await t2.put(marksPath("ENG"), { marks: [{ studentId: f.student1.id, marks: 65 }, { studentId: f.student2.id, marks: 70 }] });
    await t2.put(marksPath("SCI"), { marks: [{ studentId: f.student1.id, marks: 55 }, { studentId: f.student2.id, absent: true }] });

    const st = await t2.get(sectionPath());
    expect(st.body).toMatchObject({ status: "DRAFT", complete: true, students: 2 });
    expect((await t2.post(sectionPath("/verify"))).status).toBe(403);
    expect((await hm.post(sectionPath("/publish"))).body.error).toBe("invalid_status");
    const v = await t1.post(sectionPath("/verify"));
    expect(v.status).toBe(200);
    expect(v.body.status).toBe("VERIFIED");
  });

  it("verified marks are locked", async () => {
    const r = await t1.put(marksPath("BAN"), { marks: [{ studentId: f.student1.id, marks: 99 }] });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("marks_locked");
  });

  it("tabulation computes GPA, grade and merit position", async () => {
    const r = await t1.get(sectionPath("/results"));
    expect(r.status).toBe(200);
    const [s1, s2] = r.body.students;
    // student1: 85 A+(5), 65 A-(3.5), 72 A(4), 55 B(3) → 3.875 → 3.88
    expect(s1).toMatchObject({ gpa: 3.88, grade: "A-", passed: true, position: 1, totalMarks: 277 });
    // student2: BAN 30 F and SCI absent → fail
    expect(s2).toMatchObject({ gpa: 0, grade: "F", passed: false, position: 2 });
    expect(r.body.summary).toMatchObject({ students: 2, passed: 1 });
    expect((await t2.get(sectionPath("/results"))).status).toBe(403);
  });

  it("only the headmaster publishes", async () => {
    expect((await t1.post(sectionPath("/publish"))).status).toBe(403);
    expect((await as("admin").post(sectionPath("/publish"))).status).toBe(403);
    const p = await hm.post(sectionPath("/publish"));
    expect(p.status).toBe(200);
    expect(p.body.status).toBe("PUBLISHED");
    const log = await prisma.auditLog.findFirst({ where: { action: "results.publish" }, orderBy: { createdAt: "desc" } });
    expect(log?.detail).toMatchObject({ examId, to: "PUBLISHED" });
  });
});

describe("admit card & marksheet", () => {
  it("student without dues gets admit card and published marksheet", async () => {
    const s1 = as("student1");
    const a = await s1.get(`/api/exams/${examId}/admit-card/me`);
    expect(a.status).toBe(200);
    expect(a.body.admitCard.student).toMatchObject({ roll: 1, className: "Class 9", section: "A" });
    expect(a.body.admitCard.subjects).toHaveLength(4);
    const m = await s1.get(`/api/exams/${examId}/marksheet/me`);
    expect(m.status).toBe(200);
    expect(m.body.marksheet).toMatchObject({ gpa: 3.88, grade: "A-", position: 1, sectionSize: 2 });
  });

  it("other students' documents are forbidden; non-students cannot use 'me'", async () => {
    expect((await as("student1").get(`/api/exams/${examId}/marksheet/${f.student2.id}`)).status).toBe(403);
    expect((await as("teacher2").get(`/api/exams/${examId}/admit-card/${f.student1.id}`)).status).toBe(403);
    expect((await as("guardian1").get(`/api/exams/${examId}/admit-card/me`)).status).toBe(403);
    expect((await anon.get(`/api/exams/${examId}/admit-card/me`)).status).toBe(401);
  });

  it("unpublished result is not available", async () => {
    const draft = await hm.post("/api/exams", { name: `TEST Draft ${Date.now()}`, startsOn: "2027-09-01", endsOn: "2027-09-05" });
    const r = await as("student1").get(`/api/exams/${draft.body.exam.id}/marksheet/me`);
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("result_not_published");
    // admit card does not depend on publishing
    expect((await as("student1").get(`/api/exams/${draft.body.exam.id}/admit-card/me`)).status).toBe(200);
  });

  it("DUES LOCK: blocked with dues_pending, unlocks automatically when dues reach zero", async () => {
    const s2 = as("student2");
    const g = as("guardian1");
    const acc = as("accountant");
    const statement = (await acc.get(`/api/fees/students/${f.student2.id}`)).body;
    expect(statement.totals.due).toBeGreaterThan(0);

    for (const path of [`/api/exams/${examId}/admit-card/me`, `/api/exams/${examId}/marksheet/me`]) {
      const r = await s2.get(path);
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({ error: "dues_pending", due: statement.totals.due });
    }
    expect((await g.get(`/api/exams/${examId}/admit-card/${f.student2.id}`)).body.error).toBe("dues_pending");
    expect((await hm.get(`/api/exams/${examId}/marksheet/${f.student2.id}`)).body.error).toBe("dues_pending");
    const ov = await s2.get(`/api/exams/students/me/overview`);
    expect(ov.body).toMatchObject({ locked: true });

    // Accountant collects every open invoice → due 0.
    const receipts: string[] = [];
    for (const inv of statement.invoices.filter((i: { due: number }) => i.due > 0)) {
      const p = await acc.post("/api/fees/payments", { invoiceId: inv.id, amount: inv.due, method: "CASH" });
      expect(p.status).toBe(201);
      receipts.push(p.body.receipt.receiptNo);
    }
    expect((await acc.get(`/api/fees/students/${f.student2.id}`)).body.totals.due).toBe(0);

    const a = await s2.get(`/api/exams/${examId}/admit-card/me`);
    expect(a.status).toBe(200);
    const m = await g.get(`/api/exams/${examId}/marksheet/${f.student2.id}`);
    expect(m.status).toBe(200);
    expect(m.body.marksheet).toMatchObject({ grade: "F", passed: false });
    expect((await s2.get(`/api/exams/students/me/overview`)).body.locked).toBe(false);

    // A new due locks it again — nothing is cached.
    await prisma.payment.deleteMany({ where: { receiptNo: { in: receipts } } });
    expect((await s2.get(`/api/exams/${examId}/admit-card/me`)).body.error).toBe("dues_pending");
  });

  it("headmaster can return a published section to draft", async () => {
    expect((await hm.post(sectionPath("/return"), {})).status).toBe(400);
    const r = await hm.post(sectionPath("/return"), { note: "Recheck BAN" });
    expect(r.body).toMatchObject({ status: "DRAFT", returnNote: "Recheck BAN" });
    expect((await as("student1").get(`/api/exams/${examId}/marksheet/me`)).body.error).toBe("result_not_published");
  });
});
