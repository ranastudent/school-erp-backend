// Signed-in notice feed, targeted by role (audience) and class.
// audience [] = all roles; classId null = all classes. Students see their own
// class's notices, guardians their children's classes, staff every class.
// Managing notices: /api/admin/notices (SUPER_ADMIN, HEADMASTER).
import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { HttpError, idParam, institutionId, paging } from "../lib/http.js";
import { currentEnrollment, guardianOf, studentOf } from "../lib/access.js";
import type { SessionPayload } from "../lib/session.js";
import { requireAuth } from "../middleware/auth.js";

export const noticesRouter = Router();
noticesRouter.use(requireAuth);

export async function feedWhere(s: SessionPayload): Promise<Prisma.NoticeWhereInput> {
  const now = new Date();
  let classIds: string[] | null = null; // null = any class
  if (s.role === "STUDENT") {
    const e = await currentEnrollment((await studentOf(s.uid)).id);
    classIds = e ? [e.section.classId] : [];
  } else if (s.role === "GUARDIAN") {
    const g = await guardianOf(s.uid);
    const es = await Promise.all(g.children.map((c) => currentEnrollment(c.id)));
    classIds = es.filter((e) => !!e).map((e) => e!.section.classId);
  }
  return {
    institutionId: await institutionId(),
    publishedAt: { lte: now },
    AND: [
      { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      { OR: [{ audience: { isEmpty: true } }, { audience: { has: s.role } }] },
      classIds === null ? {} : { OR: [{ classId: null }, { classId: { in: classIds } }] },
    ],
  };
}

const select = {
  id: true,
  title: true,
  body: true,
  pinned: true,
  isPublic: true,
  audience: true,
  classId: true,
  schoolClass: { select: { name: true } },
  attachmentUrl: true,
  publishedAt: true,
  expiresAt: true,
} satisfies Prisma.NoticeSelect;

type N = Prisma.NoticeGetPayload<{ select: typeof select }>;
const view = ({ schoolClass, ...n }: N) => ({ ...n, className: schoolClass?.name ?? null });

noticesRouter.get("/", async (req, res) => {
  const where = await feedWhere(req.session!);
  const { skip, take, page, pageSize } = paging(req.query);
  const [total, rows] = await Promise.all([
    prisma.notice.count({ where }),
    prisma.notice.findMany({ where, select, orderBy: [{ pinned: "desc" }, { publishedAt: "desc" }], skip, take }),
  ]);
  res.json({ notices: rows.map(view), total, page, pageSize });
});

noticesRouter.get("/:id", async (req, res) => {
  const n = await prisma.notice.findFirst({ where: { AND: [await feedWhere(req.session!), { id: idParam(req) }] }, select });
  if (!n) throw new HttpError(404, "not_found");
  res.json({ notice: view(n) });
});
