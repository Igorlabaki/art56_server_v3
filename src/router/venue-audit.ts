import { Router, type Request } from "express";
import { createHash } from "node:crypto";
import type { Prisma, VenueAuditEvent } from "@prisma/client";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import prisma from "../services/prisma-client";
import { venueAuditEnabled } from "../use-cases/venue-audit/store";
import { insufficientVenuePermission, venueAccessNotFound, venueMembership, venuePermissions } from "../use-cases/venue-access/policy";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import { emptyAuditSummary, summarizeAudit } from "../use-cases/venue-audit/list-summary";

dayjs.extend(utc);
dayjs.extend(timezone);
const auditTimeZone = "America/Sao_Paulo";
const calendarDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => {
    const date = new Date(day + "T00:00:00Z");
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day;
});

const filterSchema = z.object({
    resourceId: accessIdentifier.optional(),
    q: accessIdentifier.optional(),
    actorId: accessIdentifier.optional(),
    publicActor: z.literal("1").optional(),
    category: z.enum(["COMMERCIAL", "PROPOSALS", "ACCESS", "TASKS", "AGENDA", "EXPENSES", "CHANNELS", "DOCUMENTATION"]).optional(),
    action: z.string().regex(/^[A-Z_]{1,80}$/).optional(),
    origin: z.enum(["PANEL", "PUBLIC_LINK", "ORGANIZATION"]).optional(),
    result: z.enum(["APPLIED", "DENIED"]).optional(),
    from: z.string().datetime().optional(),
    until: z.string().datetime().optional(),
    fromDay: calendarDay.optional(),
    untilDay: calendarDay.optional(),
});
const querySchema = filterSchema.extend({
    cursor: z.string().uuid().optional(),
    pageToken: z.string().max(600).regex(/^[\w-]+$/).optional(),
    includeSummary: z.literal("1").optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
});
const peopleSchema = filterSchema.omit({ actorId: true, publicActor: true }).extend({
    name: z.string().trim().max(100).optional(),
    selected: accessIdentifier.optional(),
});
const pageTokenSchema = z.object({ id: z.string().uuid().nullable(), asOf: z.string().datetime(), scope: z.string() });
type Filters = z.infer<typeof filterSchema>;

function resolvePeriod(filters: Filters, asOf: Date) {
    const today = dayjs(asOf).tz(auditTimeZone).format("YYYY-MM-DD");
    const startDay = filters.fromDay ?? dayjs.utc(today).subtract(29, "day").format("YYYY-MM-DD");
    const endDay = filters.untilDay ?? today;
    const from = filters.from ? new Date(filters.from) : dayjs.tz(startDay, auditTimeZone).toDate();
    const nextDay = dayjs.utc(endDay).add(1, "day").format("YYYY-MM-DD");
    const until = filters.until ? new Date(filters.until) : dayjs.tz(nextDay, auditTimeZone).toDate();
    return { from, until, timeZone: auditTimeZone };
}

function auditWhere(scope: Awaited<ReturnType<typeof auditReadScope>>, filters: Filters, asOf: Date) {
    const { q, category, actorId, publicActor, from, until, fromDay, untilDay, ...exact } = filters;
    const period = resolvePeriod(filters, asOf);
    const allowed = category === undefined || scope.categories.includes(category);
    const where: Prisma.VenueAuditEventWhereInput = {
        ...exact, venueId: scope.venueId,
        category: { in: !allowed ? [] : category ? [category] : scope.categories },
        ...(q && !exact.resourceId ? { resourceId: { startsWith: q } } : {}),
        ...(publicActor ? { actorId: null, AND: [{ origin: "PUBLIC_LINK" }] } : { actorId }),
        occurredAt: { gte: period.from, lt: new Date(Math.min(+period.until, +asOf)) },
    };
    return { where, period, allowed };
}

async function auditReadScope(req: Request) {
    const venueId = accessIdentifier.parse(req.params.venueId);
    const access = await venueMembership(prisma, venueId, accessActor(req));
    const rights = venuePermissions(access.permissions);
    const categories = [];
    if (rights.has("VIEW_VENUE_PROPOSALS")) categories.push("PROPOSALS");
    if (rights.has("VIEW_VENUE_PROPOSALS") && rights.has("VIEW_AMOUNTS")) categories.push("COMMERCIAL");
    if (rights.has("MANAGE_VENUE_ACCESS")) categories.push("ACCESS");
    if (rights.has("VIEW_VENUE_TASKS") || rights.has("EDIT_VENUE_TASKS")) categories.push("TASKS");
    if (["VIEW_VENUE_CALENDAR", "VIEW_PROPOSAL_DATES", "VIEW_VENUE_EVENTS"].some((permission) => rights.has(permission))) categories.push("AGENDA");
    if (rights.has("VIEW_VENUE_EXPENSES") || rights.has("EDIT_VENUE_EXPENSES")) categories.push("EXPENSES");
    if (rights.has("EDIT_VENUE_INFO")) categories.push("CHANNELS");
    if (rights.has("MANAGE_VENUE_DOCUMENTATION")) categories.push("DOCUMENTATION");
    if (!rights.has("VIEW_VENUE_LOGS") || !categories.length) throw insufficientVenuePermission();
    return { venueId, categories, canOpenProposal: rights.has("VIEW_PROPOSAL_INFO") };
}

async function present(rows: VenueAuditEvent[]) {
    const actorIds = [...new Set(rows.flatMap(({ actorId }) => actorId ? [actorId] : []))];
    const actors = actorIds.length ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, username: true },
    }) : [];
    const names = new Map(actors.map(({ id, username }) => [id, username]));
    return rows.map(({ venueId: _venueId, ...row }) => ({
        ...row,
        resourceId: row.category === "DOCUMENTATION" ? "" : row.resourceId,
        origin: row.category === "DOCUMENTATION" ? "PANEL" : row.origin,
        actorLabel: row.actorId ? names.get(row.actorId) ?? "Usuário removido"
            : row.origin === "PUBLIC_LINK" ? "Cliente via link público" : "Autor não identificado",
    }));
}

export const venueAuditRoutes = Router({ mergeParams: true });
venueAuditRoutes.use(ensureAuthenticate);
venueAuditRoutes.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
venueAuditRoutes.get("/", accessHandler(async (req, res) => {
    const scope = await auditReadScope(req);
    if (!venueAuditEnabled(scope.venueId)) return res.json({ enabled: false, items: [], nextCursor: null });
    const { cursor, pageToken, limit, includeSummary, ...filters } = querySchema.parse(req.query);
    const scopeKey = createHash("sha256").update(JSON.stringify([accessActor(req), scope.venueId, scope.categories, filters, limit])).digest("hex");
    let token: z.infer<typeof pageTokenSchema> | undefined;
    if (pageToken) {
        try {
            token = pageTokenSchema.parse(JSON.parse(Buffer.from(pageToken, "base64url").toString()));
        } catch {
            return res.status(400).json({ message: "A página informada é inválida." });
        }
        if (token.scope !== scopeKey || new Date(token.asOf) > new Date()) throw venueAccessNotFound();
    }
    const asOf = token ? new Date(token.asOf) : new Date();
    const { where, period, allowed } = auditWhere(scope, filters, asOf);
    if (period.until <= period.from) return res.status(400).json({ message: "Escolha um período válido." });
    if (!allowed) return res.json({ enabled: true, items: [], nextCursor: null, effectivePeriod: period,
        ...(includeSummary && { summary: emptyAuditSummary }),
    });

    const cursorId = token?.id ?? cursor;
    const position = cursorId
        ? await prisma.venueAuditEvent.findFirst({ where: { ...where, id: cursorId }, select: { id: true, occurredAt: true } })
        : null;
    if (cursorId && !position) throw venueAccessNotFound();
    const rows = await prisma.venueAuditEvent.findMany({
        where: {
            ...where,
            ...(position ? {
                OR: [{ occurredAt: { lt: position.occurredAt } }, { occurredAt: position.occurredAt, id: { lt: position.id } }],
            } : {}),
        },
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? page.at(-1)?.id ?? null : null;
    const [items, summary] = await Promise.all([
        present(page),
        includeSummary ? summarizeAudit(prisma, where, scope.categories.includes("COMMERCIAL")) : undefined,
    ]);
    return res.json({
        enabled: true,
        items,
        nextCursor,
        nextPageToken: nextCursor ? Buffer.from(JSON.stringify({ id: nextCursor, asOf: asOf.toISOString(), scope: scopeKey })).toString("base64url") : null,
        currentPageToken: Buffer.from(JSON.stringify({ id: cursorId ?? null, asOf: asOf.toISOString(), scope: scopeKey })).toString("base64url"),
        effectivePeriod: period,
        summary,
    });
}));

venueAuditRoutes.get("/people", accessHandler(async (req, res) => {
    const scope = await auditReadScope(req);
    if (!venueAuditEnabled(scope.venueId)) return res.json({ people: [] });
    const { name, selected, ...filters } = peopleSchema.parse(req.query);
    const { where, period, allowed } = auditWhere(scope, filters, new Date());
    if (period.until <= period.from) return res.status(400).json({ message: "Escolha um período válido." });
    if (!allowed) return res.json({ people: [] });
    const groups = await prisma.venueAuditEvent.groupBy({ by: ["actorId"], where: {
        ...where, actorId: selected ? selected : { not: null },
    } });
    const ids = groups.flatMap(({ actorId }) => actorId ? [actorId] : []);
    if (!ids.length) return res.json({ people: [] });
    const users = await prisma.user.findMany({
        where: { id: { in: ids }, ...(name && { username: { contains: name } }) },
        select: { id: true, username: true },
        orderBy: [{ username: "asc" }, { id: "asc" }],
        take: 12,
    });
    const people = users.map(({ id, username }) => ({ id, label: username }));
    if (selected && !people.length) people.push({ id: selected, label: "Usuário removido" });
    return res.json({ people });
}));

venueAuditRoutes.get("/:eventId", accessHandler(async (req, res) => {
    const { venueId, categories, canOpenProposal } = await auditReadScope(req);
    if (!venueAuditEnabled(venueId)) throw venueAccessNotFound();
    const id = z.string().uuid().parse(req.params.eventId);
    const event = await prisma.venueAuditEvent.findFirst({ where: { venueId, id, category: { in: categories } } });
    if (!event) throw venueAccessNotFound();
    const [item] = await present([event]);
    const proposal = canOpenProposal && event.resourceType === "PROPOSAL"
        ? await prisma.proposal.findFirst({ where: { venueId, id: event.resourceId }, select: { id: true } })
        : null;
    return res.json({ ...item, resourceHref: proposal ? `/proposal/${proposal.id}` : null });
}));
