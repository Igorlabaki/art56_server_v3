import { testStore } from "./policy-test-db";
import { consentRouter } from "./consent";
import { privateConsent, scopesFor } from "./private-ar756";
import express from "express";
import { it, expect, vi } from "vitest";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { AddressInfo } from "node:net";
vi.mock("../middleware/ensureAuthenticate", () => ({ ensureAuthenticate: vi.fn() }));

it("binds agenda choices to a private ticket, live membership and deployment", async () => {
  const { store } = testStore();
  const digest = (...parts: string[]) =>
    createHmac("sha256", "synthetic").update(JSON.stringify(parts)).digest("hex");
  const binding = { userId: "u", sub: "sub", googleId: "123", venueId: "A", organizationId: "org" };
  const provider = {
    issuer: "https://issuer.example/",
    resource: "https://panel.example/mcp/v1",
    clientId: "pilot",
  };
  const panel = "https://panel.example",
    browser = "b".repeat(43);
  const features = { availability: true, occupancy: true, pricing: true, services: true };
  let permissions = "USE_MCP,VIEW_VENUE_EVENTS,VIEW_VENUE_ANALYSIS";
  const reader = {
    userVenuePermission: {
      findMany: async () => [
        {
          permissions,
          venue: { id: "A", organizationId: "org", name: "AR756" },
          userOrganization: { organizationId: "org" },
        },
      ],
    },
  } as never;
  const app = express();
  app.use(
    consentRouter({
      ...provider,
      panel,
      reader,
      store,
      binding,
      features,
      digest,
      prefix: "p/",
      bridgeAuth: "synthetic",
      google: { client: "test", secret: "test" },
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/mcp/";
    const now = Math.floor(Date.now() / 1000);
    const request = {
      ...provider,
      userId: "u",
      sub: "sub",
      scopes: ["agenda:read"],
      modes: [],
      expiresAt: now + 100,
      consentUntil: now + 300,
    };
    expect(privateConsent(binding, request, now)).toBe(false);
    expect(scopesFor()).not.toContain("agenda:read");
    const start = async () =>
      (
        await (
          await fetch(url + "bridge/start", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer synthetic" },
            body: JSON.stringify(request),
          })
        ).json()
      ).ticket;
    const post = (ticket: string, body: object) =>
      fetch(url + "consent", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: panel,
          cookie: "__Host-eh-proof=" + browser,
          authorization: "Bearer " + digest("google", browser, ticket, binding.googleId),
        },
        body: JSON.stringify({ ticket, ...body }),
      });
    const ticket = await start(),
      second = await start();
    const preview = await (await post(ticket, { action: "preview" })).json();
    expect(preview.offered).toEqual({ availability: true, occupancy: true });
    const allow = { action: "allow", venueId: "A", offer: preview.offer };
    for (const [code, payload] of [
      [ticket, allow],
      [second, { ...allow, availability: true }],
      [ticket, { ...allow, availability: true, venueId: "C" }],
    ] as const)
      expect((await post(code, payload)).status).toBe(403);
    permissions = "USE_MCP,VIEW_VENUE_EVENTS";
    expect((await post(ticket, { ...allow, occupancy: true })).status).toBe(403);
    const offer = (await (await post(ticket, { action: "preview" })).json()).offer;
    expect((await post(ticket, { ...allow, offer, occupancy: true })).status).toBe(403);
    expect((await post(ticket, { ...allow, offer, availability: true })).status).toBe(200);
    const grant = JSON.parse(
      (await store.get("p/consent:" + digest(provider.issuer, binding.sub, provider.clientId)))!,
    );
    expect(grant).toMatchObject({ availability: true, occupancy: false, commercialStudies: false });
    expect((await post(ticket, { ...allow, offer, availability: true })).status).toBe(403);
    request.scopes = ["pricing:read", "services:read"];
    permissions = "USE_MCP,VIEW_VENUE_PRICES,VIEW_VENUE_SERVICES";
    const cat = await start();
    const previewCat = await (await post(cat, { action: "preview" })).json();
    expect(previewCat.offered).toMatchObject({
      pricing: true,
      services: true,
      availability: false,
      occupancy: false,
    });
    const approve = { ...allow, offer: previewCat.offer };
    expect((await post(cat, approve)).status).toBe(403);
    expect((await post(cat, { ...approve, availability: true })).status).toBe(403);
    permissions = "USE_MCP,VIEW_VENUE_SERVICES";
    expect((await post(cat, { ...approve, pricing: true })).status).toBe(403);
    const latest = await (await post(cat, { action: "preview" })).json();
    expect((await post(cat, { ...approve, offer: latest.offer, services: true })).status).toBe(200);
    const saved = JSON.parse(
      (await store.get("p/consent:" + digest(provider.issuer, binding.sub, provider.clientId)))!,
    );
    expect(saved).toMatchObject({ services: true, pricing: false, availability: false, occupancy: false });
  } finally {
    server.close();
  }
});
