// Idempotent demo seed. Safe to run on every deploy: it only creates what is missing.
// Demo password comes from SEED_DEMO_PASSWORD (see .env.example).
import "../src/lib/env.js"; // must stay the first import
import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { DEMO_ACCOUNTS, DEMO_PASSWORD, demoEnabled } from "../src/lib/demo.js";

const prisma = new PrismaClient();

async function main() {
  const pwd = process.env.SEED_DEMO_PASSWORD;
  if (!pwd) {
    console.log("SEED_DEMO_PASSWORD not set — skipping demo seed");
    return;
  }
  const hash = await bcrypt.hash(pwd, 10);

  let inst = await prisma.institution.findFirst();
  if (!inst) {
    inst = await prisma.institution.create({
      data: {
        name: "Adarsha High School",
        nameBn: "আদর্শ উচ্চ বিদ্যালয়",
        eiin: "123456",
        address: "ঢাকা, বাংলাদেশ",
        phone: "01700-000000",
        email: "info@adarsha.edu.bd",
      },
    });
  }
  const institutionId = inst.id;

  const year = await prisma.academicYear.upsert({
    where: { institutionId_name: { institutionId, name: "2027" } },
    update: {},
    create: {
      institutionId,
      name: "2027",
      startsOn: new Date("2027-01-01"),
      endsOn: new Date("2027-12-31"),
      isCurrent: true,
    },
  });

  const user = (username: string, name: string, role: Role) =>
    prisma.user.upsert({
      where: { username },
      update: {},
      create: { institutionId, username, name, role, passwordHash: hash },
    });

  await user("admin", "সিস্টেম অ্যাডমিন", Role.SUPER_ADMIN);
  await user("headmaster", "মো. আব্দুর রহমান", Role.HEADMASTER);
  await user("accountant", "সালমা খাতুন", Role.ACCOUNTANT);

  const teacherSpecs = [
    { username: "teacher1", name: "রফিকুল ইসলাম", designation: "সিনিয়র শিক্ষক", qualification: "এমএসসি (গণিত)", exp: 12 },
    { username: "teacher2", name: "নাসরিন আক্তার", designation: "সহকারী শিক্ষক", qualification: "এমএ (ইংরেজি)", exp: 6 },
  ];
  const teachers = [];
  for (const t of teacherSpecs) {
    const u = await user(t.username, t.name, Role.TEACHER);
    teachers.push(
      await prisma.teacher.upsert({
        where: { userId: u.id },
        update: {},
        create: { userId: u.id, designation: t.designation, qualification: t.qualification, experienceYrs: t.exp },
      }),
    );
  }

  const subjects = [];
  for (const s of [
    { code: "BAN", name: "বাংলা" },
    { code: "ENG", name: "ইংরেজি" },
    { code: "MATH", name: "গণিত" },
    { code: "SCI", name: "বিজ্ঞান" },
  ]) {
    subjects.push(
      await prisma.subject.upsert({
        where: { institutionId_code: { institutionId, code: s.code } },
        update: {},
        create: { institutionId, ...s },
      }),
    );
  }

  const sections = [];
  for (const [level, cname] of [[6, "Class 6"], [7, "Class 7"], [8, "Class 8"], [9, "Class 9"], [10, "Class 10"]] as const) {
    const c = await prisma.schoolClass.upsert({
      where: { institutionId_name: { institutionId, name: cname } },
      update: {},
      create: { institutionId, name: cname, level },
    });
    const sec = await prisma.section.upsert({
      where: { classId_name: { classId: c.id, name: "A" } },
      update: {},
      create: { classId: c.id, name: "A", room: `${level}01` },
    });
    sections.push(sec);
  }

  // teacher1 is class teacher of Class 9-A
  const nine = sections[3];
  if (!nine.classTeacherId) {
    await prisma.section.update({ where: { id: nine.id }, data: { classTeacherId: teachers[0].id } });
  }
  for (const [i, sub] of subjects.entries()) {
    await prisma.sectionSubject.upsert({
      where: { sectionId_subjectId: { sectionId: nine.id, subjectId: sub.id } },
      update: {},
      create: { sectionId: nine.id, subjectId: sub.id, teacherId: teachers[i % 2].id },
    });
  }

  const gUser = await user("guardian1", "আবুল কালাম", Role.GUARDIAN);
  const guardian = await prisma.guardian.upsert({
    where: { userId: gUser.id },
    update: {},
    create: { userId: gUser.id, relation: "Father" },
  });

  const studentSpecs = [
    { username: "student1", name: "তানভীর আহমেদ", no: "S2027001", roll: 1 },
    { username: "student2", name: "ফারিহা ইসলাম", no: "S2027002", roll: 2 },
  ];
  for (const s of studentSpecs) {
    const u = await user(s.username, s.name, Role.STUDENT);
    const st = await prisma.student.upsert({
      where: { userId: u.id },
      update: {},
      create: { userId: u.id, studentNo: s.no, guardianId: guardian.id },
    });
    await prisma.enrollment.upsert({
      where: { studentId_academicYearId: { studentId: st.id, academicYearId: year.id } },
      update: {},
      create: { studentId: st.id, sectionId: nine.id, academicYearId: year.id, roll: s.roll },
    });
  }

  await seedWebsite(institutionId);
  await seedRoutineAndCalendar(nine.id, year.id);
  await seedFees(institutionId, year.id, year.name, nine.classId);
  await seedExam(year.id, nine.id);
  await seedPhase6(institutionId, nine.classId);
  if (demoEnabled()) await seedDemoAccounts(institutionId, year.id, year.name);

  console.log("Seed complete");
}

// ---- Phase 2: public website content (only fills what is missing) ----------
async function seedWebsite(institutionId: string) {
  const inst = await prisma.institution.findUniqueOrThrow({ where: { id: institutionId } });
  if (!inst.about) {
    await prisma.institution.update({
      where: { id: institutionId },
      data: {
        establishedYear: 1985,
        about: "Adarsha High School is a co-educational secondary school committed to quality education.",
        aboutBn:
          "আদর্শ উচ্চ বিদ্যালয় ১৯৮৫ সালে প্রতিষ্ঠিত একটি সহশিক্ষা মাধ্যমিক বিদ্যালয়। মানসম্মত শিক্ষা ও নৈতিক মূল্যবোধ গঠনে আমরা প্রতিশ্রুতিবদ্ধ।",
        mission: "প্রতিটি শিক্ষার্থীকে জ্ঞান, দক্ষতা ও নৈতিকতায় সমৃদ্ধ করা।",
        vision: "একটি আধুনিক, প্রযুক্তিনির্ভর ও মানবিক শিক্ষা প্রতিষ্ঠান।",
        headMessage: "আমাদের বিদ্যালয়ের ওয়েবসাইটে আপনাকে স্বাগতম।",
      },
    });
  }

  const notices = [
    { title: "২০২৭ শিক্ষাবর্ষের ক্লাস শুরু", body: "১ জানুয়ারি ২০২৭ থেকে সকল শ্রেণির ক্লাস শুরু হবে।", pinned: true },
    { title: "বার্ষিক ক্রীড়া প্রতিযোগিতা", body: "ফেব্রুয়ারির শেষ সপ্তাহে বার্ষিক ক্রীড়া প্রতিযোগিতা অনুষ্ঠিত হবে।", pinned: false },
  ];
  for (const n of notices) {
    const exists = await prisma.notice.findFirst({ where: { institutionId, title: n.title } });
    if (!exists) await prisma.notice.create({ data: { institutionId, ...n, isPublic: true } });
  }

  for (const r of [
    { year: 2025, examName: "SSC", className: "Class 10", appeared: 120, passed: 114, gpa5: 38 },
    { year: 2026, examName: "SSC", className: "Class 10", appeared: 132, passed: 128, gpa5: 45 },
  ]) {
    await prisma.resultSummary.upsert({
      where: { institutionId_year_examName: { institutionId, year: r.year, examName: r.examName } },
      update: {},
      create: { institutionId, ...r },
    });
  }

  if ((await prisma.admissionInfo.count({ where: { institutionId } })) === 0) {
    await prisma.admissionInfo.create({
      data: {
        institutionId,
        title: "ভর্তি বিজ্ঞপ্তি ২০২৭",
        session: "2027",
        classes: "Class 6 – Class 9",
        description: "৬ষ্ঠ থেকে ৯ম শ্রেণিতে সীমিত আসনে ভর্তি চলছে।",
        requirements: "জন্ম নিবন্ধন সনদ, পূর্ববর্তী শ্রেণির প্রশংসাপত্র, ২ কপি ছবি",
        applicationFee: 500,
        seats: 60,
        contactPhone: "01700-000000",
      },
    });
  }

  if ((await prisma.galleryItem.count({ where: { institutionId } })) === 0) {
    await prisma.galleryItem.createMany({
      data: [
        { institutionId, title: "বিদ্যালয় ভবন", imageUrl: "/images/gallery/building.jpg", album: "Campus", sortOrder: 1 },
        { institutionId, title: "বার্ষিক ক্রীড়া", imageUrl: "/images/gallery/sports.jpg", album: "Events", sortOrder: 2 },
      ],
    });
  }
}

// ---- Phase 3: routine for Class 9-A and the 2027 calendar ------------------
async function seedRoutineAndCalendar(sectionId: string, academicYearId: string) {
  if ((await prisma.routineSlot.count({ where: { sectionId } })) === 0) {
    const assignments = await prisma.sectionSubject.findMany({
      where: { sectionId },
      include: { subject: true },
      orderBy: { subject: { code: "asc" } },
    });
    const times = [
      ["09:00", "09:45"],
      ["09:50", "10:35"],
      ["10:40", "11:25"],
      ["11:30", "12:15"],
    ];
    const data = [];
    // Bangladesh school week: Saturday(6), Sunday(0) … Wednesday(3); Thursday(4) too.
    for (const day of [6, 0, 1, 2, 3, 4]) {
      for (const [p, [startTime, endTime]] of times.entries()) {
        const a = assignments[(p + day) % assignments.length];
        data.push({ sectionId, dayOfWeek: day, periodNo: p + 1, startTime, endTime, subjectId: a?.subjectId, teacherId: a?.teacherId });
      }
    }
    await prisma.routineSlot.createMany({ data });
  }

  const events = [
    { title: "শিক্ষাবর্ষ শুরু", type: "EVENT", startsOn: "2027-01-01", endsOn: "2027-01-01" },
    { title: "শহীদ দিবস ও আন্তর্জাতিক মাতৃভাষা দিবস", type: "HOLIDAY", startsOn: "2027-02-21", endsOn: "2027-02-21" },
    { title: "স্বাধীনতা দিবস", type: "HOLIDAY", startsOn: "2027-03-26", endsOn: "2027-03-26" },
    { title: "অর্ধবার্ষিক পরীক্ষা", type: "EXAM", startsOn: "2027-06-15", endsOn: "2027-06-30" },
    { title: "বিজয় দিবস", type: "HOLIDAY", startsOn: "2027-12-16", endsOn: "2027-12-16" },
    { title: "বার্ষিক পরীক্ষা", type: "EXAM", startsOn: "2027-11-15", endsOn: "2027-11-30" },
  ] as const;
  for (const e of events) {
    const exists = await prisma.calendarEvent.findFirst({ where: { academicYearId, title: e.title } });
    if (!exists) {
      await prisma.calendarEvent.create({
        data: { academicYearId, title: e.title, type: e.type, startsOn: new Date(e.startsOn), endsOn: new Date(e.endsOn) },
      });
    }
  }
}

// ---- Phase 4: fee heads, structure, January invoices ------------------------
// student1's January invoice is paid; student2 still owes it (used to demo the dues lock).
async function seedFees(institutionId: string, academicYearId: string, yearName: string, nineClassId: string) {
  const heads: Record<string, string> = {};
  for (const h of [
    { code: "ADM", name: "ভর্তি ফি" },
    { code: "TUI", name: "মাসিক বেতন" },
    { code: "EXM", name: "পরীক্ষা ফি" },
  ]) {
    const row = await prisma.feeHead.upsert({
      where: { institutionId_code: { institutionId, code: h.code } },
      update: {},
      create: { institutionId, ...h },
    });
    heads[h.code] = row.id;
  }
  const classes = await prisma.schoolClass.findMany({ where: { institutionId } });
  for (const c of classes) {
    for (const [code, amount] of [["TUI", 500 + c.level * 50], ["EXM", 400]] as const) {
      await prisma.feeStructure.upsert({
        where: { academicYearId_classId_feeHeadId: { academicYearId, classId: c.id, feeHeadId: heads[code] } },
        update: {},
        create: { academicYearId, classId: c.id, feeHeadId: heads[code], amount },
      });
    }
  }

  const next = async (prefix: string) => {
    const key = `${prefix}-${yearName}`;
    const c = await prisma.counter.upsert({ where: { key }, update: { value: { increment: 1 } }, create: { key, value: 1 } });
    return `${key}-${String(c.value).padStart(5, "0")}`;
  };
  const tuition = await prisma.feeStructure.findUniqueOrThrow({
    where: { academicYearId_classId_feeHeadId: { academicYearId, classId: nineClassId, feeHeadId: heads.TUI } },
  });
  const title = "January 2027 tuition";
  for (const username of ["student1", "student2"]) {
    const st = await prisma.student.findFirstOrThrow({ where: { user: { username } } });
    let inv = await prisma.invoice.findUnique({ where: { studentId_title: { studentId: st.id, title } } });
    if (!inv) {
      inv = await prisma.invoice.create({
        data: {
          invoiceNo: await next("INV"),
          studentId: st.id,
          academicYearId,
          title,
          dueOn: new Date("2027-01-15"),
          amount: tuition.amount,
          items: { create: [{ feeHeadId: heads.TUI, description: "মাসিক বেতন (জানুয়ারি)", amount: tuition.amount }] },
        },
      });
      if (username === "student1") {
        const acc = await prisma.user.findUnique({ where: { username: "accountant" } });
        await prisma.payment.create({
          data: {
            receiptNo: await next("RCP"),
            invoiceId: inv.id,
            studentId: st.id,
            amount: inv.amount,
            method: "CASH",
            receivedById: acc?.id,
          },
        });
      }
    }
  }
}

// ---- Phase 5: a published Half Yearly exam for Class 9-A ---------------------
async function seedExam(academicYearId: string, sectionId: string) {
  const exam = await prisma.exam.upsert({
    where: { academicYearId_name: { academicYearId, name: "Half Yearly 2027" } },
    update: {},
    create: { academicYearId, name: "Half Yearly 2027", startsOn: new Date("2027-06-15"), endsOn: new Date("2027-06-30") },
  });
  const es = await prisma.examSection.findUnique({ where: { examId_sectionId: { examId: exam.id, sectionId } } });
  if (es) return;
  const subjects = await prisma.sectionSubject.findMany({ where: { sectionId }, orderBy: { subject: { code: "asc" } } });
  const enrollments = await prisma.enrollment.findMany({ where: { sectionId, academicYearId }, orderBy: { roll: "asc" } });
  const scores = [
    [85, 78, 92, 74],
    [72, 81, 66, 88],
  ];
  await prisma.mark.createMany({
    data: enrollments.flatMap((e, i) =>
      subjects.map((ss, j) => ({
        examId: exam.id,
        studentId: e.studentId,
        subjectId: ss.subjectId,
        sectionId,
        marks: scores[i % scores.length][j % 4],
        enteredById: null,
      })),
    ),
    skipDuplicates: true,
  });
  const hm = await prisma.user.findUnique({ where: { username: "headmaster" } });
  await prisma.examSection.create({
    data: { examId: exam.id, sectionId, status: "PUBLISHED", verifiedAt: new Date(), publishedAt: new Date(), publishedById: hm?.id },
  });
}

// ---- Phase 6: targeted notices and a sample leave application ---------------
async function seedPhase6(institutionId: string, nineClassId: string) {
  const targeted = [
    { title: "৯ম শ্রেণির অভিভাবক সভা", body: "শনিবার সকাল ১০টায় ৯ম শ্রেণির অভিভাবক সভা অনুষ্ঠিত হবে।", audience: [Role.STUDENT, Role.GUARDIAN], classId: nineClassId },
    { title: "শিক্ষক সভা", body: "বৃহস্পতিবার ছুটির পর সকল শিক্ষকের সভা।", audience: [Role.TEACHER, Role.HEADMASTER], classId: null },
  ];
  for (const n of targeted) {
    const exists = await prisma.notice.findFirst({ where: { institutionId, title: n.title } });
    if (!exists) await prisma.notice.create({ data: { institutionId, ...n, isPublic: false } });
  }

  const t2 = await prisma.user.findUnique({ where: { username: "teacher2" } });
  if (t2 && (await prisma.leaveApplication.count({ where: { applicantId: t2.id } })) === 0) {
    await prisma.leaveApplication.create({
      data: {
        applicantId: t2.id,
        applicantRole: Role.TEACHER,
        type: "CASUAL",
        fromDate: new Date("2027-01-20"),
        toDate: new Date("2027-01-21"),
        days: 2,
        reason: "পারিবারিক অনুষ্ঠান",
      },
    });
  }
}

// ---- Public demo accounts (one per role, shared password on the login page) ----
// Their own small world in Class 8-A so visitors' clicks never touch the 9-A data.
// Passwords are reset to DEMO_PASSWORD on every run.
async function seedDemoAccounts(institutionId: string, academicYearId: string, yearName: string) {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const users: Record<string, { id: string }> = {};
  const specs = [...DEMO_ACCOUNTS, { username: "demo.student2", role: "STUDENT", name: "সুমাইয়া আক্তার" } as const];
  for (const a of specs) {
    users[a.username] = await prisma.user.upsert({
      where: { username: a.username },
      update: { passwordHash: hash, isDemo: true, isActive: true, mustChangePwd: false },
      create: { institutionId, username: a.username, name: a.name, role: a.role as Role, passwordHash: hash, isDemo: true },
    });
  }

  const teacher = await prisma.teacher.upsert({
    where: { userId: users["demo.teacher"].id },
    update: {},
    create: { userId: users["demo.teacher"].id, designation: "সহকারী শিক্ষক", qualification: "বিএসসি (বিজ্ঞান)", experienceYrs: 4, showOnWebsite: false },
  });
  const eight = await prisma.section.findFirstOrThrow({ where: { name: "A", schoolClass: { institutionId, name: "Class 8" } } });
  if (!eight.classTeacherId) await prisma.section.update({ where: { id: eight.id }, data: { classTeacherId: teacher.id } });
  const subjects = await prisma.subject.findMany({ where: { institutionId }, orderBy: { code: "asc" } });
  for (const sub of subjects) {
    await prisma.sectionSubject.upsert({
      where: { sectionId_subjectId: { sectionId: eight.id, subjectId: sub.id } },
      update: {},
      create: { sectionId: eight.id, subjectId: sub.id, teacherId: teacher.id },
    });
  }

  const guardian = await prisma.guardian.upsert({
    where: { userId: users["demo.guardian"].id },
    update: {},
    create: { userId: users["demo.guardian"].id, relation: "Mother" },
  });
  const kids = [
    { username: "demo.student", no: "S2027101", roll: 1 },
    { username: "demo.student2", no: "S2027102", roll: 2 },
  ];
  const studentIds: string[] = [];
  for (const k of kids) {
    const st = await prisma.student.upsert({
      where: { userId: users[k.username].id },
      update: {},
      create: { userId: users[k.username].id, studentNo: k.no, guardianId: guardian.id },
    });
    studentIds.push(st.id);
    const taken = await prisma.enrollment.findFirst({ where: { sectionId: eight.id, academicYearId, roll: k.roll, NOT: { studentId: st.id } } });
    await prisma.enrollment.upsert({
      where: { studentId_academicYearId: { studentId: st.id, academicYearId } },
      update: {},
      create: { studentId: st.id, sectionId: eight.id, academicYearId, roll: taken ? 100 + k.roll : k.roll },
    });
  }

  await seedRoutineAndCalendar(eight.id, academicYearId);

  // January tuition: demo.student has paid, demo.student2 still owes it (dues lock demo).
  const tui = await prisma.feeHead.findUniqueOrThrow({ where: { institutionId_code: { institutionId, code: "TUI" } } });
  const fs = await prisma.feeStructure.findUniqueOrThrow({
    where: { academicYearId_classId_feeHeadId: { academicYearId, classId: eight.classId, feeHeadId: tui.id } },
  });
  const next = async (prefix: string) => {
    const key = `${prefix}-${yearName}`;
    const c = await prisma.counter.upsert({ where: { key }, update: { value: { increment: 1 } }, create: { key, value: 1 } });
    return `${key}-${String(c.value).padStart(5, "0")}`;
  };
  const title = "January 2027 tuition";
  for (const [i, studentId] of studentIds.entries()) {
    if (await prisma.invoice.findUnique({ where: { studentId_title: { studentId, title } } })) continue;
    const inv = await prisma.invoice.create({
      data: {
        invoiceNo: await next("INV"),
        studentId,
        academicYearId,
        title,
        dueOn: new Date("2027-01-15"),
        amount: fs.amount,
        items: { create: [{ feeHeadId: tui.id, description: "মাসিক বেতন (জানুয়ারি)", amount: fs.amount }] },
      },
    });
    if (i === 0) {
      await prisma.payment.create({
        data: { receiptNo: await next("RCP"), invoiceId: inv.id, studentId, amount: inv.amount, method: "BKASH", receivedById: users["demo.accountant"].id },
      });
    }
  }

  await seedExam(academicYearId, eight.id); // published Half Yearly result for 8-A

  // Something waiting in the demo teacher's approvals and inbox.
  if (!(await prisma.leaveApplication.count({ where: { studentId: studentIds[1] } }))) {
    await prisma.leaveApplication.create({
      data: {
        applicantId: users["demo.guardian"].id,
        applicantRole: Role.GUARDIAN,
        studentId: studentIds[1],
        sectionId: eight.id,
        type: "SICK",
        fromDate: new Date("2027-01-24"),
        toDate: new Date("2027-01-25"),
        days: 2,
        reason: "জ্বর",
      },
    });
  }
  if (!(await prisma.supportTicket.count({ where: { userId: users["demo.guardian"].id } }))) {
    await prisma.supportTicket.create({
      data: {
        userId: users["demo.guardian"].id,
        role: Role.GUARDIAN,
        studentId: studentIds[0],
        sectionId: eight.id,
        category: "ACADEMIC",
        subject: "সহায়কের মাধ্যমে প্রশ্ন",
        message: "বিজ্ঞান মেলায় অংশ নিতে কী করতে হবে?",
      },
    });
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
