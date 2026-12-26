import {calendarReaders,reportReader} from "../use-cases/venue/read-permissions";
import type {AgendaFeatures} from "./private-ar756";
import type { ConsentStore } from "./policy-store";
import express from "express";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import type { AuthenticatedRequest } from "../types/authenticated-request";
import { tools } from "./policy";
import { PrivateBinding, privateConsent } from "./private-ar756";
import { privateIdentity } from "./private-identity";

// Preview allowlist is an additional restriction, never a substitute for membership.
export function pilotVenue(venueId: string, organizationId: string) {
  return organizationId === "mcp-fixture-org" &&
    (venueId === "mcp-fixture-venue" || venueId === "mcp-fixture-venue-b");
}

const ticket = z.string().regex(/^[a-zA-Z0-9_-]{32,128}$/);
const id = z.string().min(1).max(191);
const pending = z
  .object({
    userId: id,
    sub: id,
    issuer: id,
    clientId: id,
    resource: z.string().url(),
    scopes: z.array(id).min(1),
    modes: z.array(z.enum(["analytics", "quote", "finance", "records", "cache"])),
    expiresAt: z.number().int(),
    consentUntil: z.number().int(),
  })
  .strict();
const choice = z
  .object({ ticket, venueId: id.optional(), offer:id.optional(), pricing:z.literal(true).optional(), services:z.literal(true).optional(), availability:z.literal(true).optional(), occupancy:z.literal(true).optional(), commercialStudies: z.literal(true).optional(), action: z.enum(["preview", "allow", "cancel", "revoke"]) })
  .strict();
type Ports = {
  features?: AgendaFeatures;
  google?: {client:string; secret:string};
  binding?: PrivateBinding;
  previewSubject?: string;
  reader: PrismaClient;
  prefix: string;
  digest: (...parts: string[]) => string;
  panel: string;
  bridgeAuth: string;
  store: ConsentStore;
  issuer: string;
  clientId: string;
  resource: string;
};
// Only a trusted IdP bridge may create pending tickets. Browser cannot choose subject or scopes.
export function consentRouter({
  features={},
  google,
  binding,
  previewSubject,
  reader,
  prefix,
  digest,
  store,
  issuer,
  clientId,
  resource,
  panel,
  bridgeAuth,
}: Ports) {
  if (binding && previewSubject) throw new Error("Conflicting MCP identities");
  const router = express.Router();
  const identity = binding ? privateIdentity(router, {binding,google,issuer,panel,store,prefix,digest}) : undefined;
  // Server-to-server handoff. The IdP owns login, PKCE, exact redirects and refresh rotation.
  router.post("/mcp/bridge/:step", express.json({ limit: 4096 }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const actual = Buffer.from(req.get("authorization") || ""),
      expected = Buffer.from("Bearer " + bridgeAuth);
    if (req.get("origin") || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.sendStatus(403);
      return;
    }
    try {
      if (req.params.step === "start") {
        const request = pending.parse(req.body);
        if (binding && !privateConsent(binding, request, Math.floor(Date.now()/1000), features)) {
          return void res.sendStatus(403);
        }
        if (previewSubject && (request.sub !== previewSubject || request.userId !== "mcp-fixture-user" ||
          ![
            [["context:read"], []],
            [["context:read", "commercial:read"], ["analytics"]],
            [["context:read", "finance:read"], ["finance"]],
            [["context:read", "commercial:read", "finance:read"], ["analytics", "finance"]],
          ].some(pair => JSON.stringify(pair) === JSON.stringify([request.scopes, request.modes])))) {
          res.sendStatus(403);
          return;
        }
        const now = Math.floor(Date.now() / 1000);
        if (
          request.issuer !== issuer ||
          request.clientId !== clientId ||
          request.resource !== resource ||
          request.expiresAt <= now ||
          request.expiresAt > now + 600 ||
          request.consentUntil <= now ||
          request.consentUntil > now + 30 * 86400 ||
          (request.modes.includes("records") && !request.scopes.includes("records:read"))
        ) {
          res.sendStatus(400);
          return;
        }
        const code = randomBytes(32).toString("base64url");
        await store.insert(prefix + "pending:" + digest(code), JSON.stringify(request), request.expiresAt);
        const proof = previewSubject ? "." + digest("preview-only", previewSubject, code) : "";
        res.json({ ticket: code, consentUrl: new URL(panel).origin + "/mcp/consent#" + code + proof });
        return;
      }
      if (req.params.step !== "result") {
        res.sendStatus(404);
        return;
      }
      const code = ticket.parse(req.body.ticket);
      const raw = await store.take(prefix + "decision:" + digest(code));
      if (typeof raw !== "string") {
        res.sendStatus(204);
        return;
      }
      res.json(JSON.parse(raw));
    } catch (e) {
      res.sendStatus(e instanceof z.ZodError ? 400 : 503);
    }
  });
  router.post("/mcp/consent", express.json({ limit: 2048 }), (req,res,next) => {
    if (identity) return identity(req,res,next);
    if (!previewSubject) return ensureAuthenticate(req,res,next);
    const code = ticket.safeParse(req.body?.ticket);
    if (!code.success || req.get("origin") !== new URL(panel).origin) return void res.sendStatus(403);
    const expected = Buffer.from("Bearer " + digest("preview-only",previewSubject,code.data));
    const received = Buffer.from(req.get("authorization") || "");
    if (received.length !== expected.length || !timingSafeEqual(expected,received)) return void res.sendStatus(403);
    (req as AuthenticatedRequest).user = {id:"mcp-fixture-user"};
    next();
  }, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const userId = (req as AuthenticatedRequest).user.id;
      const { ticket, venueId, action, commercialStudies, availability, occupancy, pricing, services, offer } = choice.parse(req.body);
      const key = prefix + "pending:" + digest(ticket);
      const raw = await store.get(key);
      if (typeof raw !== "string") {
        res.sendStatus(403);
        return;
      }
      const request = pending.parse(JSON.parse(raw));
      const now = Math.floor(Date.now() / 1000);
      if (
        userId !== request.userId ||
        (binding && (!privateConsent(binding, request, now, features) || (venueId && venueId !== binding.venueId))) ||
        (previewSubject && request.sub !== previewSubject) ||
        request.issuer !== issuer ||
        request.resource !== resource ||
        request.clientId !== clientId ||
        request.expiresAt <= now ||
        request.expiresAt > now + 600 ||
        request.consentUntil <= now ||
        request.consentUntil > now + 30 * 86400 ||
        !request.scopes.every((scope) => (binding && scope==="services:read") || Object.values(tools).some((t) => t[1].includes(scope)))
      ) {
        res.sendStatus(403);
        return;
      }
      const consentKey = prefix + "consent:" + digest(issuer, request.sub, clientId);
      const rows = await reader.userVenuePermission.findMany({
        where: binding ? {
          venueId: binding.venueId,
          venue: { organizationId: binding.organizationId, name: "AR756" },
          userOrganization: { userId, organizationId: binding.organizationId, user: { id: binding.userId, googleId:binding.googleId } },
        } : { userOrganization: { userId } },
        select: {
          permissions: true,
          venue: { select: { id: true, name: true, organizationId: true } },
          userOrganization: { select: { organizationId: true } },
        },
      });
      const venues = rows.filter(
        (row) =>
          (!binding || (row.venue.id === binding.venueId && row.venue.organizationId === binding.organizationId &&
            row.venue.name === "AR756")) &&
          (!previewSubject || pilotVenue(row.venue.id, row.venue.organizationId)) &&
          row.venue.organizationId === row.userOrganization.organizationId &&
          row.permissions
            .split(",")
            .map((p) => p.trim())
            .includes("USE_MCP"),
      );
      // Bind the options shown to this ticket and recompute rights before accepting.
      const calendar = !!binding && request.scopes.includes("agenda:read") && venues.length===1;
      const rights = venues[0]?.permissions.split(",").map(p=>p.trim()) ?? [];
      const catalog = !!binding && venues.length===1 && request.scopes.some(x=>x==="pricing:read" || x==="services:read");
      const offered = {
        ...(catalog ? {
          pricing: !!features.pricing && request.scopes.includes("pricing:read") && rights.includes("VIEW_VENUE_PRICES"),
          services: !!features.services && request.scopes.includes("services:read") && rights.includes("VIEW_VENUE_SERVICES"),
        } : {}),
        availability: calendar && !!features.availability && calendarReaders.some(r=>rights.includes(r)),
        occupancy: calendar && !!features.occupancy && rights.includes(reportReader),
      };
      const proof = digest("calendar-options",ticket,JSON.stringify(offered));
      if ((availability || occupancy || pricing || services) && (action!=="allow" || offer!==proof ||
          (pricing && !offered.pricing) || (services && !offered.services) ||
          (availability && !offered.availability) || (occupancy && !offered.occupancy))) {
        res.sendStatus(403);
        return;
      }
      if (action === "preview") {
        res.json({
          clientId,
          resource,
          scopes: request.scopes,
          ...(calendar || catalog ? {offered,offer:proof} : {}),
          expiresAt: request.consentUntil,
          venues: venues.map((x) => ({ id: x.venue.id, name: x.venue.name })),
        });
        return;
      }
      const chosen = venues.find((row) => row.venue.id === venueId);
      if (action === "allow" && (!chosen || (binding && request.scopes.every(x=>["agenda:read","pricing:read","services:read"].includes(x)) && !pricing && !services && !availability && !occupancy))) {
        res.sendStatus(403);
        return;
      }
      const revision = randomUUID();
      const grant = {
        ...request,
        ...(catalog ? { pricing: pricing===true, services: services===true } : {}),
        availability: availability===true,
        occupancy: occupancy===true,
        commercialStudies: !!binding && action === "allow" && commercialStudies === true &&
          request.scopes.includes("commercial:read") && request.modes.includes("analytics"),
        revision,
        active: true,
        expiresAt: request.consentUntil,
        venueId,
        organizationId: chosen?.venue.organizationId,
        rights: chosen?.permissions.split(",").map((p) => p.trim()),
      };
      const decision = JSON.stringify({
        action,
        sub: request.sub,
        grant_id: action === "allow" ? revision : undefined,
      });
      const ok = await store.decide({
        pending: key, expected: raw, consent: consentKey, decision: prefix + "decision:" + digest(ticket),
        action, grant: JSON.stringify(grant), until: request.consentUntil, answer: decision,
      });
      if (!ok) {
        res.sendStatus(409);
        return;
      }
      res.json({ action });
    } catch (e) {
      res.sendStatus(e instanceof z.ZodError ? 400 : 503);
    }
  });
  return router;
}
