import { effectiveRights } from "./policy";
import { PrismaClient } from "@prisma/client";
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { policyStore } from "./policy-store";
import { consentRouter, pilotVenue } from "./consent";
import cors from "cors";
import { createRouter, Runtime } from "./http";
import { auth0Verifier } from "./auth0";
import { matchesPrivateGrant, privateScopes, scopesFor, privateConsentSeconds } from "./private-ar756";

const id = z.string().min(1).max(191);
const grantSchema = z.object({
  userId: id,
  venueId: id,
  organizationId: id,
  sub: id,
  revision: id,
  pricing: z.boolean().optional(),
  services: z.boolean().optional(),
  availability: z.boolean().optional(),
  occupancy: z.boolean().optional(),
  commercialStudies: z.boolean().optional(),
  issuer: id,
  clientId: id,
  resource: z.string().url(),
  scopes: z.array(id),
  rights: z.array(id),
  expiresAt: z.number().int(),
  active: z.literal(true),
  modes: z.array(z.enum(["quote", "finance", "analytics", "records", "cache"])),
});
const tokenSchema = z.object({
  active: z.literal(true),
  iss: id,
  sub: id,
  aud: z.union([id, z.array(id)]),
  client_id: id,
  exp: z.number().int(),
  scope: z.string(),
  grant_id: id,
  token_type: z.string().regex(/^bearer$/i),
  token_use: z.literal("access_token"),
});
function required(name: string) {
  const value = process.env["EVENTHUB_MCP_" + name];
  if (!value) throw new Error("MCP configuration missing: " + name);
  return value;
}
function https(name: string) {
  const value = required(name),
    url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search)
    throw new Error("Invalid MCP endpoint");
  return value;
}
async function post(url: string, authorization: string, body: string, type: string) {
  const result = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { authorization, "content-type": type },
    body,
    signal: AbortSignal.timeout(900),
  });
  if (!result.ok) throw new Error("Unavailable dependency");
  return result.json();
}
export function runtime(): Runtime & { consent: ReturnType<typeof consentRouter> } {
  const issuer = https("OAUTH_ISSUER"),
    clientId = required("OAUTH_CLIENT_ID"),
    resource = https("RESOURCE_URL"),
    verify = process.env.EVENTHUB_MCP_OAUTH_PROVIDER === "auth0"
      ? auth0Verifier(issuer, resource, clientId)
      : introspector(),
    key = required("SIGNING_KEY");
  if (key.length < 32 || new URL(resource).pathname !== "/mcp/v1")
    throw new Error("Invalid MCP configuration");
  const readerUrl = required("READER_DATABASE_URL");
  const policyUrl = required("POLICY_DATABASE_URL");
  if (!policyUrl.startsWith("mysql://") || policyUrl === readerUrl ||
      (new URL(policyUrl).host === new URL(readerUrl).host &&
       new URL(policyUrl).username === new URL(readerUrl).username))
    throw new Error("Separate MCP database credentials required");
  const reader = new PrismaClient({ datasourceUrl: readerUrl });
  const digest = (...parts: string[]) =>
    createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
  const prefix = "eh:" + digest(resource) + ":";
  const store = policyStore(new PrismaClient({ datasourceUrl: policyUrl }), prefix,
    Number(process.env.EVENTHUB_MCP_MAX_CONCURRENT ?? "1"));
  const bridgeAuth = required("BRIDGE_TOKEN");
  const privateBranch = process.env.VERCEL_GIT_COMMIT_REF === "mcp-ar756-private";
  if (privateBranch && (process.env.VERCEL_ENV !== "preview" ||
      process.env.EVENTHUB_MCP_OAUTH_PROVIDER !== "auth0" ||
      process.env.EVENTHUB_MCP_PRIVATE_ENABLED !== "true" ||
      new URL(resource).hostname !== process.env.VERCEL_BRANCH_URL ||
      ![readerUrl,policyUrl].every((url,i) => {
        const db = new URL(url);
        return db.protocol === "mysql:" && db.searchParams.get("sslaccept") === "strict" &&
          db.pathname === "/ar756" && db.hostname.endsWith(".psdb.cloud") &&
          createHash("sha256").update(db.username).digest("hex") === required(i ? "CONTROL_PIN" : "READER_PIN");
      }))) {
    throw new Error("Private deployment not configured");
  }
  const binding = privateBranch ? {
    googleId: z.string().regex(/^[0-9]{10,30}$/).parse(required("PRIVATE_GOOGLE_ID")),
    sub: id.parse(required("PRIVATE_SUBJECT").trim()),
    userId: id.parse(required("PRIVATE_USER_ID").trim()),
    venueId: id.parse(required("PRIVATE_VENUE_ID").trim()),
    organizationId: id.parse(required("PRIVATE_ORG_ID").trim()),
  } : undefined;
  const features = {
    pricing: !!binding && process.env.EVENTHUB_MCP_PRIVATE_PRICING === "true",
    services: !!binding && process.env.EVENTHUB_MCP_PRIVATE_SERVICES === "true",
    availability: !!binding && process.env.EVENTHUB_MCP_PRIVATE_AVAILABILITY === "true",
    occupancy: !!binding && process.env.EVENTHUB_MCP_PRIVATE_OCCUPANCY === "true",
  };
  const previewSubject = process.env.VERCEL_ENV === "preview" &&
    process.env.VERCEL_GIT_COMMIT_REF === "mcp-policy-state" &&
    resource === "https://art56-server-v3-git-mcp-policy-state-igorlabakis-projects.vercel.app/mcp/v1"
    ? required("TEST_SUBJECT").trim() : undefined;
  if (bridgeAuth.length < 32) throw new Error("Invalid bridge configuration");
  return {
    supportedScopes: binding ? [...scopesFor(features), "offline_access"] : undefined,
    reader,
    issuer,
    resource,
    consent: consentRouter({
      google: binding ? { client:required("GOOGLE_CLIENT"), secret:required("GOOGLE_SECRET") } : undefined,
      binding, features,
      previewSubject,
      reader,
      prefix,
      digest,
      store,
      issuer,
      clientId,
      resource,
      panel: https("PANEL_URL"),
      bridgeAuth,
    }),
    origins: required("ORIGINS")
      .split(",")
      .map((x) => new URL(x.trim()).origin),
    async authenticate(token) {
      const result = tokenSchema.safeParse(await verify(token));
      if (!result.success) return null;
      const t = result.data;
      if (
        t.iss !== issuer ||
        t.client_id !== clientId ||
        ![t.aud].flat().includes(resource) ||
        t.exp <= Date.now() / 1000
      )
        return null;
      const raw = await store.get(prefix + "consent:" + digest(issuer, t.sub, clientId));
      if (typeof raw !== "string") return null;
      const parsed = grantSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      const g = parsed.data;
      if (binding && (!matchesPrivateGrant(binding, g) || g.expiresAt > Date.now()/1000 + privateConsentSeconds ||
        g.scopes.some(scope => !["agenda:read","pricing:read","services:read"].includes(scope) && !privateScopes.includes(scope)) ||
        g.modes.some(mode => mode !== "analytics" && mode !== "finance"))) return null;
      if (previewSubject && (t.sub !== previewSubject || g.userId !== "mcp-fixture-user" ||
          !pilotVenue(g.venueId, g.organizationId))) return null;
      if (
        g.issuer !== issuer ||
        g.sub !== t.sub ||
        g.resource !== resource ||
        g.clientId !== clientId ||
        g.revision !== t.grant_id ||
        g.expiresAt <= Date.now() / 1000
      )
        return null;
      const membership = await reader.userVenuePermission.findFirst({
        where: {
          venueId: g.venueId,
          venue: { organizationId: g.organizationId, organization: { id: g.organizationId },
            ...(binding ? { name: "AR756" } : {}) },
          userOrganization: { organizationId: g.organizationId, userId: g.userId,
            user: { id: g.userId, ...(binding ? {googleId: binding.googleId} : {}) } },
        },
        select: { id: true, accessRevision: true, permissions: true, venue: { select: { name: true } } },
      });
      if (!membership || (binding && membership.venue.name !== "AR756")) return null;
      const rights = effectiveRights(membership.permissions, g.rights, !!binding, {pricing: features.pricing && g.pricing, services: features.services && g.services});
      if (!rights.includes("USE_MCP")) return null;
      return {
        privateAR756: !!binding,
        pricing: features.pricing && g.pricing === true,
        services: features.services && g.services === true,
        availability: features.availability && g.availability === true,
        occupancy: features.occupancy && g.occupancy === true,
        commercialStudies: !!binding && g.commercialStudies === true,
        key,
        userId: g.userId,
        organizationId: g.organizationId,
        venueId: g.venueId,
        label: membership.venue.name,
        grant: g.revision,
        revision: digest(membership.id, String(membership.accessRevision), raw),
        scopes: t.scope
          .split(" ")
          .filter((x) => g.scopes.includes(x))
          .sort(),
        rights,
        modes: g.modes,
      };
    },
    acquire(s, id) {
      return store.acquire(digest(s.grant), digest(s.venueId), id);
    },
    release(_s, id) {
      return store.release(id);
    },
    quota(s) {
      return store.quota(digest(s.grant), digest(s.venueId));
    },
    async audit(s, id, tool, status, ms) {
      const event = {
        id,
        at: new Date().toISOString(),
        user: digest(s.userId),
        venue: digest(s.venueId),
        version: "2.0",
        tool,
        status,
        ms,
      };
      await store.audit(id, JSON.stringify(event));
    },
  };
}
function introspector() {
  const endpoint = https("INTROSPECTION_URL"), authorization = required("INTROSPECTION_AUTH");
  return (token: string) => post(endpoint, authorization,
    new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
    "application/x-www-form-urlencoded");
}
export function mcpRouter() {
  const rt = runtime(),
    router = createRouter(rt);
  router.use("/mcp/consent", cors({ origin: new URL(https("PANEL_URL")).origin, methods: ["POST"] }));
  router.use(rt.consent);
  return router;
}
