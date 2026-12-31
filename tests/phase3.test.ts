// Phase 3: academics, routine, calendar, attendance.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db.js";
import { as } from "./helpers.js";
import { fixtures } from "./fixtures.js";

let f: Awaited<ReturnType<typeof fixtures>>;
beforeAll(async () => {
  f = await fixtures();
});
afterAll(() => prisma.$disconnect());

const anon = as(null);

describe("academics", () => {
  it("staff list classes; students cannot", async () => {
    const r = await as("teacher2").get("/api/academics/classes");
    expect(r.status).toBe(200);
    expect(r.body.classes.length).toBe(5);
    expect((await as("student1").get("/api/academics/classes")).status).toBe(403);
    expect((await anon.get("/api/academics/classes")).status).toBe(401);
  });

  it("section roster: teacher of the section yes, other teacher no", async () => {
    const ok = await as("teacher2").get(`/api/academics/sections/${f.nineA.id}/students`);
    expect(ok.status).toBe(200);
    expect(ok.body.students.map((s: { roll: number }) => s.roll)).toEqual([1, 2]);
    expect((await as("teacher2").get(`/api/academics/sections/${f.eightA.id}/students`)).status).toBe(403);
    expect((await as("guardian1").get(`/api/academics/sections/${f.nineA.id}/students`)).status).toBe(403);
  });

  it("only admin/headmaster change structure", async () => {
    expect((await as("teacher1").post("/api/academics/subjects", { name: "X", code: "X1" })).status).toBe(403);
    const s = await as("headmaster").post("/api/academics/subjects", { name: "Test Subject", code: "tst" });
    expect(s.status).toBe(201);
    expect(s.body.subject.code).toBe("TST");
    await prisma.subject.delete({ where: { id: s.body.subject.id } });
    const sec = await as("admin").get(`/api/academics/sections/${f.nineA.id}`);
    expect(sec.body.section.subjects.length).toBe(4);
    expect(sec.body.section.classTeacher.id).toBe(f.teacher1.id);
  });
});

describe("routine", () => {
  it("student sees own section routine, not another section's", async () => {
    const me = await as("student1").get("/api/routine/me");
    expect(me.status).toBe(200);
    expect(me.body.section.id).toBe(f.nineA.id);
    expect(me.body.slots.length).toBe(24);
    expect((await as("student1").get(`/api/routine/sections/${f.nineA.id}`)).status).toBe(200);
    expect((await as("student1").get(`/api/routine/sections/${f.eightA.id}`)).status).toBe(403);
  });

  it("teacher gets own schedule only", async () => {
    const r = await as("teacher2").get("/api/routine/me");
    expect(r.status).toBe(200);
    expect(r.body.slots.length).toBeGreaterThan(0);
    expect(r.body.slots.every((s: { teacher: { id: string } }) => s.teacher.id === f.teacher2.id)).toBe(true);
  });

  it("guardian sees children's routines", async () => {
    const r = await as("guardian1").get("/api/routine/me");
    expect(r.status).toBe(200);
    expect(r.body.children).toHaveLength(2);
    expect((await as("guardian1").get(`/api/routine/sections/${f.eightA.id}`)).status).toBe(403);
    expect((await as("accountant").get("/api/routine/me")).status).toBe(403);
  });

  it("headmaster replaces a routine; teacher double-booking is rejected", async () => {
    const hm = as("headmaster");
    const nine = (await hm.get(`/api/routine/sections/${f.nineA.id}`)).body.slots;
    const busy = nine.find((s: { teacher: { id: string } | null }) => s.teacher?.id === f.teacher1.id);
    const conflict = await hm.put(`/api/routine/sections/${f.eightA.id}`, {
      slots: [{ dayOfWeek: busy.dayOfWeek, periodNo: 1, startTime: busy.startTime, endTime: busy.endTime, teacherId: f.teacher1.id }],
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe("teacher_conflict");

    const ok = await hm.put(`/api/routine/sections/${f.eightA.id}`, {
      slots: [{ dayOfWeek: 5, periodNo: 1, startTime: "08:00", endTime: "08:40", teacherId: f.teacher1.id, subjectId: f.subjects[0].id }],
    });
    expect(ok.status).toBe(200);
    expect(ok.body.slots).toHaveLength(1);

    const bad = await hm.put(`/api/routine/sections/${f.eightA.id}`, {
      slots: [{ dayOfWeek: 1, periodNo: 1, startTime: "10:00", endTime: "09:00" }],
    });
    expect(bad.status).toBe(400);
    const dup = await hm.put(`/api/routine/sections/${f.eightA.id}`, {
      slots: [
        { dayOfWeek: 1, periodNo: 1, startTime: "08:00", endTime: "08:40" },
        { dayOfWeek: 1, periodNo: 1, startTime: "09:00", endTime: "09:40" },
      ],
    });
    expect(dup.body.error).toBe("duplicate_period");
    expect((await hm.put(`/api/routine/sections/${f.eightA.id}`, { slots: [] })).status).toBe(200);
  });

  it("teachers cannot edit routines", async () => {
    expect((await as("teacher1").put(`/api/routine/sections/${f.nineA.id}`, { slots: [] })).status).toBe(403);
    expect((await anon.get("/api/routine/me")).status).toBe(401);
  });
});

describe("academic calendar", () => {
  it("public calendar lists public events of the current year", async () => {
    const r = await anon.get("/api/public/calendar");
    expect(r.status).toBe(200);
    expect(r.body.year.name).toBe("2027");
    expect(r.body.events.some((e: { type: string }) => e.type === "HOLIDAY")).toBe(true);
    const h = await anon.get("/api/public/calendar?type=HOLIDAY");
    expect(h.body.events.every((e: { type: string }) => e.type === "HOLIDAY")).toBe(true);
    expect((await anon.get("/api/public/calendar?type=BOGUS")).status).toBe(400);
  });

  it("private events only for signed-in users; CRUD by headmaster only", async () => {
    const hm = as("headmaster");
    const c = await hm.post("/api/calendar", { title: "Staff meeting", type: "MEETING", startsOn: "2027-01-10", isPublic: false });
    expect(c.status).toBe(201);
    expect(c.body.event.endsOn).toBe("2027-01-10");
    const pub = await anon.get("/api/public/calendar");
    expect(pub.body.events.some((e: { id: string }) => e.id === c.body.event.id)).toBe(false);
    const priv = await as("student1").get("/api/calendar");
    expect(priv.body.events.some((e: { id: string }) => e.id === c.body.event.id)).toBe(true);
    expect((await hm.patch(`/api/calendar/${c.body.event.id}`, { endsOn: "2027-01-01" })).status).toBe(400);
    expect((await as("teacher1").post("/api/calendar", { title: "x", startsOn: "2027-01-10" })).status).toBe(403);
    expect((await hm.del(`/api/calendar/${c.body.event.id}`)).status).toBe(204);
  });
});

describe("attendance", () => {
  const DATE = "2026-12-20";
  afterAll(async () => {
    await prisma.attendance.deleteMany({ where: { date: { gte: new Date("2026-12-01"), lte: new Date("2026-12-31") } } });
  });

  it("subject teacher marks a section day; roster shows statuses", async () => {
    const t2 = as("teacher2");
    const r = await t2.put(`/api/attendance/sections/${f.nineA.id}`, {
      date: DATE,
      records: [
        { studentId: f.student1.id, status: "PRESENT" },
        { studentId: f.student2.id, status: "ABSENT", remark: "sick" },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.saved).toBe(2);
    const day = await t2.get(`/api/attendance/sections/${f.nineA.id}?date=${DATE}`);
    expect(day.body.students.map((s: { status: string }) => s.status)).toEqual(["PRESENT", "ABSENT"]);
    // re-marking updates, does not duplicate
    await t2.put(`/api/attendance/sections/${f.nineA.id}`, {
      date: DATE,
      records: [{ studentId: f.student2.id, status: "LATE" }],
    });
    expect(await prisma.attendance.count({ where: { date: new Date(DATE) } })).toBe(2);
  });

  it("rejects future dates, outsiders, unrelated teachers and students", async () => {
    const t2 = as("teacher2");
    const future = await t2.put(`/api/attendance/sections/${f.nineA.id}`, {
      date: "2099-01-01",
      records: [{ studentId: f.student1.id, status: "PRESENT" }],
    });
    expect(future.body.error).toBe("future_date");
    const outsider = await as("headmaster").put(`/api/attendance/sections/${f.eightA.id}`, {
      date: DATE,
      records: [{ studentId: f.student1.id, status: "PRESENT" }],
    });
    expect(outsider.body.error).toBe("student_not_in_section");
    expect(
      (await t2.put(`/api/attendance/sections/${f.eightA.id}`, { date: DATE, records: [{ studentId: f.student1.id, status: "PRESENT" }] }))
        .status,
    ).toBe(403);
    expect(
      (await as("student1").put(`/api/attendance/sections/${f.nineA.id}`, { date: DATE, records: [{ studentId: f.student1.id, status: "PRESENT" }] }))
        .status,
    ).toBe(403);
    expect((await anon.get(`/api/attendance/sections/${f.nineA.id}`)).status).toBe(401);
  });

  it("holiday dates cannot be marked", async () => {
    const hm = as("headmaster");
    const h = await hm.post("/api/calendar", { title: "Test holiday", type: "HOLIDAY", startsOn: "2026-12-15" });
    expect(h.status).toBe(201);
    const r = await as("teacher1").put(`/api/attendance/sections/${f.nineA.id}`, {
      date: "2026-12-15",
      records: [{ studentId: f.student1.id, status: "PRESENT" }],
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("holiday");
    const day = await as("teacher1").get(`/api/attendance/sections/${f.nineA.id}?date=2026-12-15`);
    expect(day.body.holiday).toBe(true);
    await hm.del(`/api/calendar/${h.body.event.id}`);
  });

  it("class teacher sees the section report; subject teacher does not", async () => {
    const q = `?from=2026-12-01&to=2026-12-31`;
    const r = await as("teacher1").get(`/api/attendance/sections/${f.nineA.id}/report${q}`);
    expect(r.status).toBe(200);
    expect(r.body.daysMarked).toBe(1);
    const s1 = r.body.students.find((s: { studentId: string }) => s.studentId === f.student1.id);
    expect(s1).toMatchObject({ present: 1, total: 1, percent: 100 });
    expect((await as("teacher2").get(`/api/attendance/sections/${f.nineA.id}/report${q}`)).status).toBe(403);
  });

  it("student sees own; guardian sees child; others are blocked", async () => {
    const q = `?from=2026-12-01&to=2026-12-31`;
    const me = await as("student1").get(`/api/attendance/me${q}`);
    expect(me.status).toBe(200);
    expect(me.body.records[0]).toMatchObject({ date: DATE, status: "PRESENT" });
    expect((await as("student1").get(`/api/attendance/students/${f.student2.id}${q}`)).status).toBe(403);
    const g = await as("guardian1").get(`/api/attendance/students/${f.student2.id}${q}`);
    expect(g.status).toBe(200);
    expect(g.body.summary.late).toBe(1);
    expect((await as("teacher2").get(`/api/attendance/students/${f.student1.id}${q}`)).status).toBe(403);
    expect((await as("teacher1").get(`/api/attendance/students/${f.student1.id}${q}`)).status).toBe(200);
    expect((await as("accountant").get(`/api/attendance/students/${f.student1.id}${q}`)).status).toBe(403);
  });
});
