// Role-based access control. Pure functions: safe to import anywhere,
// including middleware (edge runtime).

export const ROLES = [
  "SUPER_ADMIN",
  "HEADMASTER",
  "TEACHER",
  "ACCOUNTANT",
  "STUDENT",
  "GUARDIAN",
] as const;

export type AppRole = (typeof ROLES)[number];

export type Permission =
  | "institution.manage"
  | "users.manage"
  | "academics.manage"
  | "teachers.view"
  | "students.view_all"
  | "students.view_own_section"
  | "marks.enter_own_subject"
  | "results.verify_section"
  | "results.publish"
  | "attendance.take"
  | "leave.approve_staff"
  | "leave.approve_student"
  | "fees.manage"
  | "fees.view"
  | "fees.waive_approve"
  | "notices.publish"
  | "website.manage"
  | "self.view";

const MATRIX: Record<AppRole, Permission[]> = {
  SUPER_ADMIN: [
    "institution.manage",
    "users.manage",
    "academics.manage",
    "teachers.view",
    "students.view_all",
    "notices.publish",
    "website.manage",
    "fees.view",
    "self.view",
  ],
  HEADMASTER: [
    "users.manage",
    "academics.manage",
    "teachers.view",
    "students.view_all",
    "results.publish",
    "leave.approve_staff",
    "fees.waive_approve",
    "fees.view",
    "notices.publish",
    "website.manage",
    "self.view",
  ],
  TEACHER: [
    "teachers.view",
    "students.view_own_section",
    "marks.enter_own_subject",
    "attendance.take",
    "self.view",
  ],
  ACCOUNTANT: ["students.view_all", "fees.manage", "fees.view", "self.view"],
  STUDENT: ["self.view"],
  GUARDIAN: ["self.view"],
};

/** Class teacher is not a separate role: a TEACHER assigned to a section. */
const CLASS_TEACHER_EXTRA: Permission[] = [
  "results.verify_section",
  "leave.approve_student",
];

export function permissionsFor(role: AppRole, isClassTeacher = false): Permission[] {
  const base = MATRIX[role] ?? [];
  return role === "TEACHER" && isClassTeacher ? [...base, ...CLASS_TEACHER_EXTRA] : base;
}

export function can(
  role: AppRole,
  permission: Permission,
  isClassTeacher = false,
): boolean {
  return permissionsFor(role, isClassTeacher).includes(permission);
}

/** Each role's home inside the ERP. */
export const ROLE_HOME: Record<AppRole, string> = {
  SUPER_ADMIN: "/dashboard/admin",
  HEADMASTER: "/dashboard/headmaster",
  TEACHER: "/dashboard/teacher",
  ACCOUNTANT: "/dashboard/accounts",
  STUDENT: "/dashboard/student",
  GUARDIAN: "/dashboard/guardian",
};

/** Which roles may open a dashboard path prefix. */
const PATH_ROLES: { prefix: string; roles: AppRole[] }[] = [
  { prefix: "/dashboard/admin", roles: ["SUPER_ADMIN"] },
  { prefix: "/dashboard/headmaster", roles: ["HEADMASTER"] },
  { prefix: "/dashboard/teacher", roles: ["TEACHER"] },
  { prefix: "/dashboard/accounts", roles: ["ACCOUNTANT"] },
  { prefix: "/dashboard/student", roles: ["STUDENT"] },
  { prefix: "/dashboard/guardian", roles: ["GUARDIAN"] },
];

export function canOpenPath(role: AppRole, path: string): boolean {
  const rule = PATH_ROLES.find(
    (r) => path === r.prefix || path.startsWith(r.prefix + "/"),
  );
  // Paths every signed-in user may open (own profile / password change).
  if (!rule)
    return (
      path === "/dashboard" ||
      path === "/dashboard/profile" ||
      path.startsWith("/dashboard/profile/")
    );
  return rule.roles.includes(role);
}

export const ROLE_LABEL_BN: Record<AppRole, string> = {
  SUPER_ADMIN: "সুপার অ্যাডমিন",
  HEADMASTER: "প্রধান শিক্ষক",
  TEACHER: "শিক্ষক",
  ACCOUNTANT: "হিসাব শাখা",
  STUDENT: "শিক্ষার্থী",
  GUARDIAN: "অভিভাবক",
};
