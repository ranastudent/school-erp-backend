import { describe, expect, it } from "vitest";
import { computeResult, gradeFor, gradeForGpa } from "../src/lib/grading.js";

describe("grading", () => {
  it("maps percentages to grades", () => {
    expect(gradeFor(80, 100)).toEqual({ grade: "A+", point: 5 });
    expect(gradeFor(79, 100)).toEqual({ grade: "A", point: 4 });
    expect(gradeFor(60, 100).grade).toBe("A-");
    expect(gradeFor(50, 100).grade).toBe("B");
    expect(gradeFor(40, 100).grade).toBe("C");
    expect(gradeFor(33, 100).grade).toBe("D");
    expect(gradeFor(32, 100).grade).toBe("F");
    expect(gradeFor(40, 50).grade).toBe("A+"); // 80 %
    expect(gradeFor(null, 100).grade).toBe("F");
    expect(gradeFor(90, 100, true).grade).toBe("F");
  });

  it("respects custom pass marks", () => {
    expect(gradeFor(39, 100, false, 40).grade).toBe("F");
    expect(gradeFor(30, 100, false, 25).grade).toBe("D");
  });

  it("GPA is the average point; any F fails", () => {
    const r = computeResult(
      [
        { marks: 85, absent: false },
        { marks: 72, absent: false },
        { marks: 65, absent: false },
        { marks: 55, absent: false },
      ],
      100,
    );
    expect(r.gpa).toBe(3.88); // (5+4+3.5+3)/4 = 3.875
    expect(r.grade).toBe("A-");
    expect(r.totalMarks).toBe(277);
    expect(r.passed).toBe(true);
    const f = computeResult([{ marks: 95, absent: false }, { marks: 20, absent: false }], 100);
    expect(f).toMatchObject({ gpa: 0, grade: "F", passed: false });
  });

  it("GPA to grade", () => {
    expect(gradeForGpa(5)).toBe("A+");
    expect(gradeForGpa(4.2)).toBe("A");
    expect(gradeForGpa(0)).toBe("F");
  });
});
