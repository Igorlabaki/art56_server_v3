import { testStore } from "./policy-test-db";
import express from "express";
import { it, expect, vi } from "vitest";
import { AddressInfo } from "node:net";
import { once } from "node:events";
import { consentRouter } from "./consent";

vi.mock("../middleware/ensureAuthenticate", () => ({
  ensureAuthenticate: (
    req: express.Request & { user: { id: string } },
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (!req.get("x-pilot")) return res.sendStatus(401);
    req.user = { id: req.get("x-pilot")! };
    next();
  },
}));
it("consent binds identity, excludes unauthorized venues and consumes the ticket once", async () => {
  const {store, db} = testStore();
  const membership = (id: string, permissions: string) => ({
    permissions,
    venue: { id, name: id, organizationId: "org" },
    userOrganization: { organizationId: "org" },
  });
  const reader = {
    userVenuePermission: {
      findMany: async () => [
        membership("public", "USE_MCP,VIEW_VENUE_INFO"),
        membership("restricted", "VIEW_VENUE_INFO"),
        { ...membership("mismatched", "USE_MCP"), userOrganization: { organizationId: "other" } },
      ],
    },
  } as never;
  const app = express();
  const provider = {
    issuer: "https://auth.example",
    resource: "https://api.example/mcp/v1",
    clientId: "pilot",
  };
  app.use(
    consentRouter({
      ...provider,
      reader,
      store,
      prefix: "p/",
      digest: (...args) => args.join("-"),
      bridgeAuth: "synthetic",
      panel: "https://dashboard.example",
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const post = (path: string, payload: unknown, user = "u") =>
      fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/mcp/" + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-pilot": user, authorization: "Bearer synthetic" },
        body: JSON.stringify(payload),
      });
    const now = Math.floor(Date.now() / 1000);
    const start = async () =>
      (
        await (
          await post("bridge/start", {
            ...provider,
            userId: "u",
            sub: "subject",
            scopes: ["context:read"],
            modes: [],
            expiresAt: now + 100,
            consentUntil: now + 300,
          })
        ).json()
      ).ticket;
    const ticket = await start();
    expect((await post("consent", { ticket, action: "preview" }, "wrong")).status).toBe(403);
    const preview = await (await post("consent", { ticket, action: "preview" })).json();
    expect(preview.venues).toEqual([{ id: "public", name: "public" }]);
    expect((await post("consent", { ticket, action: "allow", venueId: "mismatched" })).status).toBe(403);
    expect((await post("consent", { ticket, action: "allow", venueId: "restricted" })).status).toBe(403);
    expect((await post("consent", { ticket, action: "allow", venueId: "public" })).status).toBe(200);
    expect((await post("consent", { ticket, action: "allow", venueId: "public" })).status).toBe(403);
    const result = await (await post("bridge/result", { ticket })).json();
    expect(result.grant_id).toBeTruthy();
    expect((await post("bridge/result", { ticket })).status).toBe(204);
    const key = "p/consent:https://auth.example-subject-pilot";
    expect(JSON.parse((await store.get(key))!).revision).toBe(result.grant_id);
    await post("consent", { ticket: await start(), action: "revoke" });
    expect(await store.get(key)).toBeNull();
  } finally {
    server.close();
    db.close();
  }
});
