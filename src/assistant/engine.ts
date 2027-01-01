// The assistant: understand the message (Gemini if configured, else rules),
// then answer with code from live ERP data the user is allowed to see.
import { prisma } from "../lib/db.js";
import type { SessionPayload } from "../lib/session.js";
import { geminiAnswer, geminiClassify, geminiEnabled } from "./gemini.js";
import { classifyRules, dhakaNow, parseDay } from "./nlu.js";
import { answer, inquiryHandover, PUBLIC_TOPIC_ABOUT, publicHandlers, publicPassages, type Answer } from "./public.js";
import type { Ctx, HistoryItem, Lang, Reply, Topic } from "./types.js";

export type Handler = (ctx: Ctx) => Promise<Answer>;
export type RoleModule = {
  handlers: Partial<Record<Topic, Handler>>;
  about: Partial<Record<Topic, string>>;
  handover: (ctx: Ctx) => Answer;
  suggestions: { bn: string[]; en: string[] };
};

const publicModule: RoleModule = {
  handlers: publicHandlers,
  about: PUBLIC_TOPIC_ABOUT,
  handover: (ctx) => inquiryHandover(ctx, ctx.message, ctx.lang === "en" ? "I don't have the answer to this." : "এই প্রশ্নের উত্তর আমার কাছে নেই।"),
  suggestions: {
    bn: ["ভর্তির তথ্য", "মাসিক বেতন কত?", "পরবর্তী ছুটি কবে?"],
    en: ["Admission info", "What is the monthly fee?", "When is the next holiday?"],
  },
};

// Signed-in roles extend the public module (registered by later steps).
const roleModules: Partial<Record<SessionPayload["role"], RoleModule>> = {};
export function registerRoleModule(role: SessionPayload["role"], m: RoleModule) {
  roleModules[role] = m;
}

function moduleFor(s: SessionPayload | null): RoleModule {
  const m = s ? roleModules[s.role] : undefined;
  if (!m) return publicModule;
  return {
    handlers: { ...publicModule.handlers, ...m.handlers },
    about: { ...publicModule.about, ...m.about },
    handover: m.handover,
    suggestions: m.suggestions,
  };
}

async function aiAllowedToday() {
  if (!geminiEnabled()) return false;
  const limit = Number(process.env.AI_DAILY_LIMIT ?? 300);
  const d = dhakaNow().toISOString().slice(0, 10);
  const since = new Date(new Date(`${d}T00:00:00.000Z`).getTime() - 6 * 3600_000);
  return (await prisma.assistantLog.count({ where: { engine: "gemini", createdAt: { gte: since } } })) < limit;
}

export async function respond(
  session: SessionPayload | null,
  message: string,
  history: HistoryItem[] = [],
  studentId?: string,
  lang: Lang = "bn",
): Promise<Reply> {
  const m = moduleFor(session);
  const allowed = Object.keys(m.handlers) as Topic[];
  const ctx: Ctx = { session, message, day: parseDay(message), studentId, lang };
  const useAi = await aiAllowedToday();

  let engine: Reply["engine"] = "rules";
  let topic: Topic | null = null;
  if (useAi) {
    topic = await geminiClassify(
      message,
      allowed.map((t) => ({ topic: t, about: m.about[t] ?? t })),
      history.filter((h) => h.role === "user").map((h) => h.text),
    );
    if (topic) engine = "gemini";
  }
  if (!topic) topic = classifyRules(message, allowed);
  // A follow-up such as "আর কালকে?" keeps the previous topic.
  if (topic === "unknown" && ctx.day) {
    const prev = [...history].reverse().find((h) => h.role === "user");
    if (prev) {
      const p = classifyRules(prev.text, allowed);
      if (p !== "unknown") topic = p;
    }
  }

  let a: Answer;
  const h = topic !== "unknown" ? m.handlers[topic] : undefined;
  if (h) {
    a = await h(ctx);
  } else {
    // Free-form: grounded on PUBLIC text only, quotes checked by code.
    const g = useAi ? await geminiAnswer(message, await publicPassages(), lang) : null;
    if (g) {
      engine = "gemini";
      a = answer(g.text, { sources: g.sources });
    } else {
      a = m.handover(ctx);
    }
  }
  if (!a.suggestions.length && (topic === "unknown" || a.handover)) a.suggestions = m.suggestions[lang];

  await prisma.assistantLog.create({
    data: { userId: session?.uid ?? null, role: session?.role ?? null, topic, engine, handover: a.handover },
  });
  return { ...a, topic, engine };
}

export const assistantEngine = () => (geminiEnabled() ? "gemini" : "rules");
