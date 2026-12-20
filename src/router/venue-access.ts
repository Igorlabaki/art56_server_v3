import { NextFunction, Request, Response, Router } from "express";
import { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import prisma from "../services/prisma-client";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { changeVenueAccess, listAvailableTeamContacts, listVenueAccess, listVenueAccessCandidates } from "../use-cases/venue-access/manage";
import { applyPermissionFunction } from "../use-cases/permission-function/apply";
import { VenueAccessError } from "../use-cases/venue-access/policy";

export const accessIdentifier = z.string().trim().min(1).max(191);
export const accessPermissions = z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/)).max(120);
const pageSchema = z.object({
    cursor: accessIdentifier.optional(),
    search: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
});
export const teamChoiceSchema = z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("existing"), contactId: accessIdentifier }).strict(),
    z.object({ mode: z.literal("create") }).strict(),
]);
const grantSchema = z.object({ userId: accessIdentifier, permissions: accessPermissions.min(1), team: teamChoiceSchema.optional() }).strict();
const functionSchema = z.object({ functionId: accessIdentifier, mode: z.enum(["venue", "organization"]).optional(), team: teamChoiceSchema.optional() }).strict();
const editSchema = z.object({ permissions: accessPermissions }).strict();
const revisionSchema = z.string().min(3).max(200);

export function accessActor(req: Request): string {
    return (req as AuthenticatedRequest).user.id;
}

export function replyAccessError(res: Response, error: unknown) {
    if (res.headersSent) {
        if (!res.destroyed) res.destroy();
        return;
    }
    if (error instanceof VenueAccessError) return res.status(error.status).json({ code: error.code, message: error.message, venueId: error.venueId });
    if (error instanceof z.ZodError) return res.status(400).json({ code: "VENUE_ACCESS_INPUT", message: "Confira os dados e tente novamente." });
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
        return res.status(409).json({ code: "VENUE_ACCESS_CONFLICT", message: "O acesso mudou. Atualize e tente novamente." });
    }
    console.error("Falha de autorização do espaço", error instanceof Error ? error.name : "UnknownError");
    return res.status(500).json({ code: "VENUE_ACCESS_FAILURE", message: "Não foi possível verificar ou alterar o acesso." });
}

export function accessHandler(handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            await handler(req, res, next);
        } catch (error) {
            replyAccessError(res, error);
        }
    };
}

export function createVenueAccessRoutes(db: PrismaClient = prisma) {
    const routes = Router({ mergeParams: true });
    routes.use(ensureAuthenticate);
    routes.use((_req, res, next) => {
        res.setHeader("Cache-Control", "no-store");
        next();
    });
    routes.get("/", accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        res.json(await listVenueAccess(db, venueId, accessActor(req), pageSchema.parse(req.query)));
    }));
    routes.get("/candidates", accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        res.json(await listVenueAccessCandidates(db, venueId, accessActor(req), pageSchema.parse(req.query)));
    }));
    routes.get("/team-candidates", accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        const mode = z.enum(["venue", "organization"]).default("venue").parse(req.query.mode);
        const userId = accessIdentifier.optional().parse(req.query.userId);
        res.json(await listAvailableTeamContacts(db, venueId, accessActor(req), pageSchema.parse(req.query), mode, userId));
    }));
    routes.post("/", accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        const { userId, permissions, team } = grantSchema.parse(req.body);
        const saved = await changeVenueAccess(db, {
            venueId, userId, actor: accessActor(req), mode: "venue", change: { action: "grant", permissions }, team,
        });
        res.status(201).json(saved?.user);
    }));
    routes.post("/:userId/function", accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        const userId = accessIdentifier.parse(req.params.userId);
        const body = functionSchema.parse(req.body);
        const match = req.get("If-Match");
        res.json(await applyPermissionFunction(db, {
            venueId, userId, actor: accessActor(req), functionId: body.functionId,
            mode: body.mode ?? "venue", expectedRevision: match || undefined, team: body.team,
        }));
    }));
    routes.patch("/:userId", accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        const userId = accessIdentifier.parse(req.params.userId);
        const expectedRevision = revisionSchema.parse(req.get("If-Match"));
        const { permissions } = editSchema.parse(req.body);
        const saved = await changeVenueAccess(db, {
            venueId, userId, actor: accessActor(req), mode: "venue", expectedRevision, change: { action: "edit", permissions },
        });
        res.json(saved?.user);
    }));
    routes.delete("/:userId", accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        const userId = accessIdentifier.parse(req.params.userId);
        const expectedRevision = revisionSchema.parse(req.get("If-Match"));
        await changeVenueAccess(db, {
            venueId, userId, actor: accessActor(req), mode: "venue", expectedRevision, change: { action: "revoke" },
        });
        res.status(204).end();
    }));
    return routes;
}
