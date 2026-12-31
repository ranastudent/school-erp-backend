import { describe, expect, it } from "vitest";
import { can, canOpenPath, permissionsFor, ROLE_HOME, ROLES } from "../src/lib/rbac.js";

describe("rbac", () => {
  it("every role has a home that it may open", () => {
    for (const r of ROLES) expect(canOpenPath(r, ROLE_HOME[r])).toBe(true);
  });

  it("students cannot open staff dashboards", () => {
    expect(canOpenPath("STUDENT", "/dashboard/admin")).toBe(false);
    expect(canOpenPath("STUDENT", "/dashboard/accounts/fees")).toBe(false);
    expect(canOpenPath("STUDENT", "/dashboard/teacher")).toBe(false);
  });

  it("prefix matching does not leak to look-alike paths", () => {
    expect(canOpenPath("ACCOUNTANT", "/dashboard/accountsx")).toBe(false);
  });

  it("only headmaster publishes results", () => {
    for (const r of ROLES) expect(can(r, "results.publish")).toBe(r === "HEADMASTER");
  });

  it("class teacher gets extra permissions only as a teacher", () => {
    expect(can("TEACHER", "results.verify_section")).toBe(false);
    expect(can("TEACHER", "results.verify_section", true)).toBe(true);
    expect(permissionsFor("STUDENT", true)).not.toContain("results.verify_section");
  });

  it("accountant manages fees but not marks", () => {
    expect(can("ACCOUNTANT", "fees.manage")).toBe(true);
    expect(can("ACCOUNTANT", "marks.enter_own_subject")).toBe(false);
  });
});
