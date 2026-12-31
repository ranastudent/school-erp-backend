// Idempotent demo seed. Safe to run on every deploy: it only creates what is missing.
// Demo password comes from SEED_DEMO_PASSWORD (see .env.example).
import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";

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

  console.log("Seed complete");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
