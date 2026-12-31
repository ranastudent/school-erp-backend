// Admin CRUD for public website content. SUPER_ADMIN and HEADMASTER
// (`website.manage`; notices need `notices.publish`).
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { ROLES } from "../lib/rbac.js";
import { prisma } from "../lib/db.js";
import { idParam, institutionId, isoDate, paging, parse } from "../lib/http.js";
import { audit, requireAuth, requirePermission } from "../middleware/auth.js";

export const adminWebsiteRouter = Router();
adminWebsiteRouter.use(requireAuth);

const manage = requirePermission("website.manage");
const opt = <T extends z.ZodType>(t: T) => t.nullable().optional();
const text = (max: number) => z.string().trim().min(1).max(max);
const url = z.string().trim().max(500).regex(/^(https?:\/\/|\/)/, "must be an http(s) URL or a /path");

// ---- Institution profile ---------------------------------------------------
const institutionSchema = z
  .object({
    name: text(200),
    nameBn: opt(text(200)),
    eiin: opt(text(20)),
    address: opt(text(300)),
    phone: opt(text(40)),
    email: opt(z.email()),
    website: opt(url),
    logoUrl: opt(url),
    establishedYear: opt(z.number().int().min(1800).max(2100)),
    about: opt(text(10_000)),
    aboutBn: opt(text(10_000)),
    mission: opt(text(5_000)),
    vision: opt(text(5_000)),
    headMessage: opt(text(10_000)),
  })
  .partial();

adminWebsiteRouter.put("/institution", manage, async (req, res) => {
  const data = parse(institutionSchema, req.body);
  const i = await prisma.institution.update({ where: { id: await institutionId() }, data });
  await audit(req.session!.uid, "website.institution.update", "Institution", i.id);
  res.json({ institution: i });
});

// ---- Generic CRUD for simple content tables ---------------------------------
type Delegate = {
  findMany: (a: object) => Promise<unknown[]>;
  count: (a: object) => Promise<number>;
  findFirst: (a: object) => Promise<unknown>;
  create: (a: object) => Promise<{ id: string }>;
  update: (a: object) => Promise<{ id: string }>;
  delete: (a: object) => Promise<unknown>;
};

function crud(opts: {
  path: string;
  entity: string;
  delegate: Delegate;
  create: z.ZodType<Record<string, unknown>>;
  update: z.ZodType<Record<string, unknown>>;
  orderBy: object | object[];
  guard: RequestHandler;
  key: string; // response key, e.g. "notice"
}) {
  const { path, delegate: d, guard, key } = opts;
  adminWebsiteRouter.get(path, guard, async (req, res) => {
    const where = { institutionId: await institutionId() };
    const { skip, take, page, pageSize } = paging(req.query);
    const [total, items] = await Promise.all([
      d.count({ where }),
      d.findMany({ where, orderBy: opts.orderBy, skip, take }),
    ]);
    res.json({ items, total, page, pageSize });
  });
  adminWebsiteRouter.get(`${path}/:id`, guard, async (req, res) => {
    const item = await d.findFirst({ where: { id: idParam(req), institutionId: await institutionId() } });
    if (!item) return res.status(404).json({ error: "not_found" });
    res.json({ [key]: item });
  });
  adminWebsiteRouter.post(path, guard, async (req, res) => {
    const data = parse(opts.create, req.body);
    const item = await d.create({ data: { ...data, institutionId: await institutionId() } });
    await audit(req.session!.uid, `website.${key}.create`, opts.entity, item.id);
    res.status(201).json({ [key]: item });
  });
  adminWebsiteRouter.patch(`${path}/:id`, guard, async (req, res) => {
    const data = parse(opts.update, req.body);
    const exists = await d.findFirst({ where: { id: idParam(req), institutionId: await institutionId() } });
    if (!exists) return res.status(404).json({ error: "not_found" });
    const item = await d.update({ where: { id: idParam(req) }, data });
    await audit(req.session!.uid, `website.${key}.update`, opts.entity, item.id);
    res.json({ [key]: item });
  });
  adminWebsiteRouter.delete(`${path}/:id`, guard, async (req, res) => {
    const exists = await d.findFirst({ where: { id: idParam(req), institutionId: await institutionId() } });
    if (!exists) return res.status(404).json({ error: "not_found" });
    await d.delete({ where: { id: idParam(req) } });
    await audit(req.session!.uid, `website.${key}.delete`, opts.entity, idParam(req));
    res.status(204).end();
  });
}

// Notices (also used in phase 6 for role/class targeting).
const noticeBase = z.object({
  title: text(200),
  body: text(20_000),
  isPublic: z.boolean().default(true),
  pinned: z.boolean().default(false),
  audience: z.array(z.enum(ROLES)).max(ROLES.length).default([]),
  classId: opt(z.string().min(1)),
  attachmentUrl: opt(url),
  publishedAt: isoDate.optional(),
  expiresAt: opt(isoDate),
});
const noticeCreate = noticeBase;
const noticeUpdate = noticeBase.partial().extend({
  isPublic: z.boolean().optional(),
  pinned: z.boolean().optional(),
  audience: z.array(z.enum(ROLES)).max(ROLES.length).optional(),
});
crud({
  path: "/notices",
  entity: "Notice",
  key: "notice",
  delegate: prisma.notice as unknown as Delegate,
  create: noticeCreate,
  update: noticeUpdate,
  orderBy: [{ pinned: "desc" }, { publishedAt: "desc" }],
  guard: requirePermission("notices.publish"),
});

const resultBase = z.object({
  year: z.number().int().min(1950).max(2100),
  examName: text(60),
  className: opt(text(60)),
  appeared: z.number().int().min(0),
  passed: z.number().int().min(0),
  gpa5: z.number().int().min(0).default(0),
  note: opt(text(500)),
});
crud({
  path: "/results",
  entity: "ResultSummary",
  key: "result",
  delegate: prisma.resultSummary as unknown as Delegate,
  create: resultBase.refine((r) => r.passed <= r.appeared && r.gpa5 <= r.passed, "passed ≤ appeared, gpa5 ≤ passed"),
  update: resultBase.partial(),
  orderBy: [{ year: "desc" }, { examName: "asc" }],
  guard: manage,
});

const admissionBase = z.object({
  title: text(200),
  session: text(20),
  classes: text(200),
  description: text(20_000),
  requirements: opt(text(10_000)),
  applicationFee: z.number().int().min(0).default(0),
  seats: opt(z.number().int().min(0)),
  opensOn: opt(isoDate),
  closesOn: opt(isoDate),
  isOpen: z.boolean().default(true),
  contactPhone: opt(text(40)),
});
crud({
  path: "/admission",
  entity: "AdmissionInfo",
  key: "admission",
  delegate: prisma.admissionInfo as unknown as Delegate,
  create: admissionBase,
  update: admissionBase.partial().extend({
    applicationFee: z.number().int().min(0).optional(),
    isOpen: z.boolean().optional(),
  }),
  orderBy: { createdAt: "desc" },
  guard: manage,
});

const galleryBase = z.object({
  title: text(200),
  imageUrl: url,
  caption: opt(text(500)),
  album: text(80).default("General"),
  sortOrder: z.number().int().default(0),
  takenOn: opt(isoDate),
});
crud({
  path: "/gallery",
  entity: "GalleryItem",
  key: "item",
  delegate: prisma.galleryItem as unknown as Delegate,
  create: galleryBase,
  update: galleryBase.partial().extend({
    album: text(80).optional(),
    sortOrder: z.number().int().optional(),
  }),
  orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
  guard: manage,
});

// ---- Inquiries (submitted from the public form) -----------------------------
adminWebsiteRouter.get("/inquiries", manage, async (req, res) => {
  const status = parse(z.enum(["NEW", "READ", "RESOLVED"]).optional(), req.query.status || undefined);
  const where = { institutionId: await institutionId(), ...(status ? { status } : {}) };
  const { skip, take, page, pageSize } = paging(req.query);
  const [total, items] = await Promise.all([
    prisma.inquiry.count({ where }),
    prisma.inquiry.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
  ]);
  res.json({ items, total, page, pageSize });
});

adminWebsiteRouter.patch("/inquiries/:id", manage, async (req, res) => {
  const data = parse(
    z.object({ status: z.enum(["NEW", "READ", "RESOLVED"]).optional(), note: opt(text(2000)) }),
    req.body,
  );
  const exists = await prisma.inquiry.findFirst({ where: { id: idParam(req), institutionId: await institutionId() } });
  if (!exists) return res.status(404).json({ error: "not_found" });
  const inquiry = await prisma.inquiry.update({ where: { id: exists.id }, data });
  res.json({ inquiry });
});

adminWebsiteRouter.delete("/inquiries/:id", manage, async (req, res) => {
  const exists = await prisma.inquiry.findFirst({ where: { id: idParam(req), institutionId: await institutionId() } });
  if (!exists) return res.status(404).json({ error: "not_found" });
  await prisma.inquiry.delete({ where: { id: exists.id } });
  res.status(204).end();
});

// ---- Teacher website profile -------------------------------------------------
adminWebsiteRouter.get("/teachers", manage, async (_req, res) => {
  const teachers = await prisma.teacher.findMany({
    where: { user: { institutionId: await institutionId() } },
    include: { user: { select: { name: true, isActive: true } } },
    orderBy: { joinedOn: "asc" },
  });
  res.json({
    teachers: teachers.map(({ user, ...t }) => ({ ...t, name: user.name, isActive: user.isActive })),
  });
});

adminWebsiteRouter.patch("/teachers/:id", manage, async (req, res) => {
  const data = parse(
    z
      .object({
        designation: text(100),
        qualification: text(300),
        experienceYrs: z.number().int().min(0).max(60),
        bio: opt(text(5000)),
        photoUrl: opt(url),
        showOnWebsite: z.boolean(),
      })
      .partial(),
    req.body,
  );
  const exists = await prisma.teacher.findFirst({
    where: { id: idParam(req), user: { institutionId: await institutionId() } },
  });
  if (!exists) return res.status(404).json({ error: "not_found" });
  const teacher = await prisma.teacher.update({ where: { id: exists.id }, data });
  await audit(req.session!.uid, "website.teacher.update", "Teacher", teacher.id);
  res.json({ teacher });
});
