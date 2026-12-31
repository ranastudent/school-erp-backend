import request from "supertest";
import { expect } from "vitest";
import { createApp } from "../src/app.js";

export const app = createApp();
export const PWD = process.env.SEED_DEMO_PASSWORD ?? "";

const cache = new Map<string, string>();
export async function tokenFor(username: string, password = PWD) {
  const key = `${username}:${password}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = await request(app).post("/api/auth/login").send({ username, password });
  expect(r.status).toBe(200);
  cache.set(key, r.body.token);
  return r.body.token as string;
}

export function clearTokenCache() {
  cache.clear();
}

/** Supertest helpers that attach a bearer token for `user` (or none). */
export function as(user: string | null) {
  const wrap = (m: "get" | "post" | "put" | "patch" | "delete") => async (path: string, body?: object) => {
    let r = request(app)[m](path);
    if (user) r = r.set("Authorization", `Bearer ${await tokenFor(user)}`);
    return body !== undefined ? r.send(body) : r;
  };
  return { get: wrap("get"), post: wrap("post"), put: wrap("put"), patch: wrap("patch"), del: wrap("delete") };
}
