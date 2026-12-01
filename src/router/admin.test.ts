import express from "express";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { sign } from "jsonwebtoken";
import { afterEach, expect, it, vi } from "vitest";
import { createAdminRoutes } from "./admin";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("guards every admin read, validates pagination, and denies a previously authorized token after revocation", async () => {
  const secret = "admin-router-test-key";
  vi.stubEnv("JWT_SECRET_KEY", secret);
  const allowed = new Set(["global-account"]);
  const repository = {
    hasAccess: vi.fn(async (id: string) => allowed.has(id)),
    venues: vi.fn(async () => ({ total: 2, items: [], page: 1, pageSize: 25, hasNextPage: false })),
    users: vi.fn(async () => ({
      total: 2,
      items: [{ id: "account", username: "Conta", email: "example@example.test", createdAt: null }],
      page: 1,
      pageSize: 25,
      hasNextPage: false,
    })),
  };
  const app = express();
  app.use("/admin", createAdminRoutes(repository));
  const origin = "/admin";
  const fetch = (url: string, options?: { method?: string; headers?: Record<string, string>; body?: string }) =>
    new Promise<{ status: number; headers: { get: (name: string) => unknown }; json: () => unknown }>((resolve) => {
      const req = new IncomingMessage(new Socket());
      req.method = options?.method ?? "GET";
      req.url = url;
      for (const [name, value] of Object.entries(options?.headers ?? {})) {
        req.headers[name.toLowerCase()] = value;
      }
      Object.assign(req, { body: options?.body ? JSON.parse(options.body) : {} });
      const res = new ServerResponse(req);
      vi.spyOn(res, "end").mockImplementation((body?: unknown) => {
        resolve({
          status: res.statusCode,
          headers: { get: (name) => res.getHeader(name) },
          json: () => JSON.parse(String(body)),
        });
        return res;
      });
      app(req, res);
    });
  const headers = (id: string) => ({ Authorization: `Bearer ${sign({ id }, secret)}` });
  const local = headers("local-account");
  const global = headers("global-account");

  expect((await fetch(`${origin}/venues`)).status).toBe(401);
  expect((await fetch(`${origin}/access`, { headers: local })).status).toBe(403);
  expect((await fetch(`${origin}/venues`, { headers: local })).status).toBe(403);
  expect((await fetch(`${origin}/users/search`, { method: "POST", headers: local })).status).toBe(403);
  expect(repository.venues).not.toHaveBeenCalled();
  expect(repository.users).not.toHaveBeenCalled();

  expect((await fetch(`${origin}/access`, { headers: global })).status).toBe(200);
  expect((await fetch(`${origin}/venues?page=0`, { headers: global })).status).toBe(400);
  const venues = await fetch(`${origin}/venues?q=Centro`, { headers: global });
  expect(venues.headers.get("cache-control")).toBe("no-store");
  expect(await venues.json()).toMatchObject({ total: 2 });
  expect(repository.venues).toHaveBeenCalledWith({ q: "Centro", page: 1, pageSize: 25 });

  const users = await fetch(`${origin}/users/search`, {
    method: "POST",
    headers: { ...global, "Content-Type": "application/json" },
    body: JSON.stringify({ q: "example@test" }),
  });
  expect(await users.json()).toMatchObject({ items: [{ username: "Conta", createdAt: null }] });
  expect(repository.users).toHaveBeenCalledWith({ q: "example@test", page: 1, pageSize: 25 });

  allowed.delete("global-account");
  expect((await fetch(`${origin}/venues`, { headers: global })).status).toBe(403);
  expect(repository.venues).toHaveBeenCalledTimes(1);
});
