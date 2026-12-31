// Look up seeded IDs for tests.
import { prisma } from "../src/lib/db.js";

export async function fixtures() {
  const section = async (cls: string) =>
    prisma.section.findFirstOrThrow({ where: { name: "A", schoolClass: { name: cls } } });
  const teacher = async (username: string) => prisma.teacher.findFirstOrThrow({ where: { user: { username } } });
  const student = async (username: string) => prisma.student.findFirstOrThrow({ where: { user: { username } } });
  return {
    nineA: await section("Class 9"),
    eightA: await section("Class 8"),
    teacher1: await teacher("teacher1"),
    teacher2: await teacher("teacher2"),
    student1: await student("student1"),
    student2: await student("student2"),
    subjects: await prisma.subject.findMany({ orderBy: { code: "asc" } }),
  };
}
