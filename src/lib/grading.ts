// Bangladesh secondary grading (percentage of full marks → letter grade, point).
// GPA = average of subject points, 2 decimals; any F (or absent) → GPA 0.00, grade F.

export type Grade = "A+" | "A" | "A-" | "B" | "C" | "D" | "F";

const SCALE: { min: number; grade: Grade; point: number }[] = [
  { min: 80, grade: "A+", point: 5 },
  { min: 70, grade: "A", point: 4 },
  { min: 60, grade: "A-", point: 3.5 },
  { min: 50, grade: "B", point: 3 },
  { min: 40, grade: "C", point: 2 },
  { min: 33, grade: "D", point: 1 },
  { min: 0, grade: "F", point: 0 },
];

/** Grade for one subject. `passMarks` (absolute) overrides the 33 % line when given. */
export function gradeFor(marks: number | null, fullMarks: number, absent = false, passMarks?: number) {
  if (absent || marks === null) return { grade: "F" as Grade, point: 0 };
  const pct = (marks / fullMarks) * 100;
  if (passMarks !== undefined && marks < passMarks) return { grade: "F" as Grade, point: 0 };
  const row = SCALE.find((s) => pct >= s.min)!;
  // Passing by passMarks but below 33 %: lowest passing grade.
  if (row.grade === "F" && passMarks !== undefined) return { grade: "D" as Grade, point: 1 };
  return { grade: row.grade, point: row.point };
}

export function gradeForGpa(gpa: number): Grade {
  if (gpa >= 5) return "A+";
  if (gpa >= 4) return "A";
  if (gpa >= 3.5) return "A-";
  if (gpa >= 3) return "B";
  if (gpa >= 2) return "C";
  if (gpa >= 1) return "D";
  return "F";
}

export type SubjectScore = { marks: number | null; absent: boolean };

export function computeResult(scores: SubjectScore[], fullMarks: number, passMarks?: number) {
  const graded = scores.map((s) => ({ ...s, ...gradeFor(s.marks, fullMarks, s.absent, passMarks) }));
  const failed = graded.some((g) => g.grade === "F");
  const avg = graded.length ? graded.reduce((a, g) => a + g.point, 0) / graded.length : 0;
  const gpa = failed ? 0 : Math.round(avg * 100) / 100;
  return {
    subjects: graded,
    totalMarks: graded.reduce((a, g) => a + (g.marks ?? 0), 0),
    fullTotal: fullMarks * graded.length,
    gpa,
    grade: failed ? ("F" as Grade) : gradeForGpa(gpa),
    passed: !failed && graded.length > 0,
  };
}
