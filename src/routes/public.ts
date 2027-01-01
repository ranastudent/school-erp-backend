// Public website data — no login. Never returns private fields
// (phones of students, password hashes, unpublished content).
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { institutionId, paging, parse } from "../lib/http.js";
import { rateLimit } from "../middleware/rate-limit.js";
import { demoAccountsPublic } from "../lib/demo.js";

export const publicRouter = Router();

/** Shared demo logins for visitors (recruiters) to try every role; [] when turned off. */
publicRouter.get("/demo-accounts", (_req, res) => {
  res.json(demoAccountsPublic());
});

const institutionPublic = {
  name: true,
  nameBn: true,
  eiin: true,
  address: true,
  phone: true,
  email: true,
  website: true,
  logoUrl: true,
  establishedYear: true,
  about: true,
  aboutBn: true,
  mission: true,
  vision: true,
  headMessage: true,
} as const;

publicRouter.get("/institution", async (_req, res) => {
  const i = await prisma.institution.findFirst({ select: institutionPublic, orderBy: { createdAt: "asc" } });
  res.json({ institution: i });
});

publicRouter.get("/teachers", async (_req, res) => {
  const iid = await institutionId();
  const teachers = await prisma.teacher.findMany({
    where: { showOnWebsite: true, user: { institutionId: iid, isActive: true } },
    include: {
      user: { select: { name: true } },
      subjects: { select: { subject: { select: { name: true } } } },
    },
    orderBy: [{ joinedOn: "asc" }],
  });
  res.json({
    teachers: teachers.map((t) => ({
      id: t.id,
      name: t.user.name,
      designation: t.designation,
      qualification: t.qualification,
      experienceYrs: t.experienceYrs,
      bio: t.bio,
      photoUrl: t.photoUrl,
      subjects: [...new Set(t.subjects.map((s) => s.subject.name))],
    })),
  });
});

publicRouter.get("/classes", async (_req, res) => {
  const iid = await institutionId();
  const classes = await prisma.schoolClass.findMany({
    where: { institutionId: iid },
    orderBy: { level: "asc" },
    include: {
      sections: {
        orderBy: { name: "asc" },
        include: {
          classTeacher: { select: { user: { select: { name: true } } } },
          _count: { select: { enrollments: true } },
        },
      },
    },
  });
  res.json({
    classes: classes.map((c) => ({
      id: c.id,
      name: c.name,
      level: c.level,
      sections: c.sections.map((s) => ({
        id: s.id,
        name: s.name,
        room: s.room,
        classTeacher: s.classTeacher?.user.name ?? null,
        students: s._count.enrollments,
      })),
    })),
  });
});

const activePublicNotice = () => ({
  isPublic: true,
  publishedAt: { lte: new Date() },
  OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
});

const noticeSelect = {
  id: true,
  title: true,
  body: true,
  pinned: true,
  attachmentUrl: true,
  publishedAt: true,
} as const;

publicRouter.get("/notices", async (req, res) => {
  const iid = await institutionId();
  const { skip, take, page, pageSize } = paging(req.query);
  const where = { institutionId: iid, ...activePublicNotice() };
  const [total, notices] = await Promise.all([
    prisma.notice.count({ where }),
    prisma.notice.findMany({
      where,
      select: noticeSelect,
      orderBy: [{ pinned: "desc" }, { publishedAt: "desc" }],
      skip,
      take,
    }),
  ]);
  res.json({ notices, total, page, pageSize });
});

publicRouter.get("/notices/:id", async (req, res) => {
  const iid = await institutionId();
  const n = await prisma.notice.findFirst({
    where: { id: req.params.id, institutionId: iid, ...activePublicNotice() },
    select: noticeSelect,
  });
  if (!n) return res.status(404).json({ error: "not_found" });
  res.json({ notice: n });
});

publicRouter.get("/results", async (_req, res) => {
  const iid = await institutionId();
  const rows = await prisma.resultSummary.findMany({
    where: { institutionId: iid },
    orderBy: [{ year: "desc" }, { examName: "asc" }],
  });
  res.json({
    results: rows.map((r) => ({
      id: r.id,
      year: r.year,
      examName: r.examName,
      className: r.className,
      appeared: r.appeared,
      passed: r.passed,
      gpa5: r.gpa5,
      passRate: r.appeared ? Math.round((r.passed / r.appeared) * 10000) / 100 : 0,
      note: r.note,
    })),
  });
});

publicRouter.get("/admission", async (_req, res) => {
  const iid = await institutionId();
  const admissions = await prisma.admissionInfo.findMany({
    where: { institutionId: iid, isOpen: true },
    orderBy: { createdAt: "desc" },
    omit: { institutionId: true },
  });
  res.json({ admissions });
});

publicRouter.get("/gallery", async (req, res) => {
  const iid = await institutionId();
  const album = typeof req.query.album === "string" ? req.query.album : undefined;
  const items = await prisma.galleryItem.findMany({
    where: { institutionId: iid, ...(album ? { album } : {}) },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    omit: { institutionId: true },
  });
  const albums = await prisma.galleryItem.groupBy({
    by: ["album"],
    where: { institutionId: iid },
    _count: true,
    orderBy: { album: "asc" },
  });
  res.json({ items, albums: albums.map((a) => ({ album: a.album, count: a._count })) });
});

const inquirySchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{6,20}$/, "invalid phone"),
  email: z.email().max(120).optional(),
  subject: z.string().trim().min(2).max(150),
  message: z.string().trim().min(5).max(3000),
  website: z.string().max(0).optional(), // honeypot: real users leave it empty
});

publicRouter.post(
  "/inquiries",
  rateLimit({ windowMs: 10 * 60_000, max: 5, key: "inquiry" }),
  async (req, res) => {
    const data = parse(inquirySchema, req.body);
    const iid = await institutionId();
    const { website: _hp, ...fields } = data;
    const q = await prisma.inquiry.create({ data: { ...fields, institutionId: iid } });
    res.status(201).json({ inquiry: { id: q.id, createdAt: q.createdAt } });
  },
);
