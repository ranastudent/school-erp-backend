// Shared types of the support assistant.
import type { SessionPayload } from "../lib/session.js";

export type Topic =
  | "greeting"
  | "thanks"
  | "human"
  | "admission"
  | "fees"
  | "dues"
  | "holidays"
  | "calendar"
  | "exams"
  | "admit_card"
  | "result"
  | "notices"
  | "contact"
  | "about"
  | "teachers"
  | "classes"
  | "gallery"
  | "routine"
  | "attendance"
  | "leave_apply"
  | "leave_status"
  | "class_teacher"
  | "marks"
  | "approvals"
  | "collection"
  | "waivers"
  | "tickets"
  | "inquiries"
  | "unknown";

export type Lang = "bn" | "en";

export type Day = { kind: "today" | "tomorrow" | "weekday"; dayOfWeek: number; label: string };

export type Card =
  | { type: "table"; title: string; rows: [string, string][] }
  | { type: "list"; title: string; items: string[] }
  | { type: "link"; label: string; href: string }
  | { type: "inquiry_form"; prefill: { subject: string; message: string } }
  | { type: "ticket_form"; prefill: { subject: string; message: string; studentId?: string; category: string } }
  | { type: "leave_form"; prefill: { fromDate: string; toDate: string; studentId?: string; reason: string } };

export type Reply = {
  text: string;
  topic: Topic;
  engine: "gemini" | "rules";
  handover: boolean;
  cards: Card[];
  sources: { label: string; href?: string }[];
  suggestions: string[];
};

export type Ctx = {
  session: SessionPayload | null;
  message: string;
  day: Day | null;
  studentId?: string; // guardian: which child (verified against DB before use)
  lang: Lang; // language of the answer text (data from the DB is shown as stored)
};

export type HistoryItem = { role: "user" | "assistant"; text: string };
