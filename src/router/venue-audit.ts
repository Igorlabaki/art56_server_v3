import { Router, type Request } from "express";
import type { VenueAuditEvent } from "@prisma/client";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import prisma from "../services/prisma-client";
import { venueAuditEnabled } from "../use-cases/venue-audit/store";
import { insufficientVenuePermission, venueAccessNotFound, venueMembership, venuePermissions } from "../use-cases/venue-access/policy";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";

const querySchema = z.object({
    cursor: z.string().uuid().optional(),
    resourceId: accessIdentifier.optional(),
    actorId: accessIdentifier.optional(),
    category: z.enum(["COMMERCIAL", "PROPOSALS", "ACCESS", "TASKS", "AGENDA", "EXPENSES", "CHANNELS"]).optional(),
    action: z.string().regex(/^[A-Z_]{1,80}$/).optional(),
    origin: z.enum(["PANEL", "PUBLIC_LINK", "ORGANIZATION"]).optional(),
    result: z.enum(["APPLIED", "DENIED"]).optional(),
    from: z.string().datetime().optional(),
    until: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
});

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
    if (!rights.has("VIEW_VENUE_LOGS") || !categories.length) throw insufficientVenuePermission();
    return { venueId, categories };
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
        actorLabel: row.actorId ? names.get(row.actorId) ?? "Usuário" : "Cliente via link público",
    }));
}

export const venueAuditRoutes = Router({ mergeParams: true });
venueAuditRoutes.use(ensureAuthenticate);
venueAuditRoutes.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
venueAuditRoutes.get("/", accessHandler(async (req, res) => {
    const { venueId, categories } = await auditReadScope(req);
    if (!venueAuditEnabled(venueId)) return res.json({ enabled: false, items: [], nextCursor: null });
    const { cursor, limit, from, until, ...filters } = querySchema.parse(req.query);
    const start = from ? new Date(from) : new Date(Date.now() - 30 * 86_400_000);
    const end = until ? new Date(until) : undefined;
    if (end && end <= start) return res.status(400).json({ message: "Escolha um período válido." });

    if (filters.category && !categories.includes(filters.category)) {
        return res.json({ enabled: true, items: [], nextCursor: null });
    }
    const where = {
        ...filters,
        venueId,
        category: filters.category ?? { in: categories },
        occurredAt: { gte: start, lt: end },
    };
    const position = cursor
        ? await prisma.venueAuditEvent.findFirst({ where: { ...where, id: cursor }, select: { id: true, occurredAt: true } })
        : null;
    if (cursor && !position) throw venueAccessNotFound();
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
    return res.json({
        enabled: true,
        items: await present(page),
        nextCursor: rows.length > limit ? page.at(-1)?.id : null,
    });
}));

venueAuditRoutes.get("/:eventId", accessHandler(async (req, res) => {
    const { venueId, categories } = await auditReadScope(req);
    if (!venueAuditEnabled(venueId)) throw venueAccessNotFound();
    const id = z.string().uuid().parse(req.params.eventId);
    const event = await prisma.venueAuditEvent.findFirst({ where: { venueId, id, category: { in: categories } } });
    if (!event) throw venueAccessNotFound();
    const [item] = await present([event]);
    return res.json(item);
}));
