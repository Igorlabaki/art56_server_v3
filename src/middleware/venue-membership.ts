import type { Request } from "express";
import { accessActor, accessHandler, accessIdentifier } from "../router/venue-access";
import prisma from "../services/prisma-client";
import { proposalPublicLookup } from "../functions/proposal-public-key";
import { insufficientVenuePermission, venueAccessNotFound, venueMembership, venuePermissions } from "../use-cases/venue-access/policy";

type Scope = (request: Request) => unknown;
type ResourceScope = (id: string) => Promise<string | null | undefined>;

export const venueParam: Scope = (req) => req.params.venueId;
export const venueQuery: Scope = (req) => req.query.venueId;
export const venueBody: Scope = (req) => req.body?.venueId;

export function requireVenueScope(scope: Scope, permissions: readonly string[] = []) {
    return accessHandler(async (req, res, next) => {
        const venueId = accessIdentifier.parse(scope(req));
        await assertVenueScope(req, venueId, permissions);
        res.setHeader("Cache-Control", "no-store");
        next();
    });
}

async function assertVenueScope(req: Request, venueId: string, permissions: readonly string[]) {
    const access = await venueMembership(prisma, venueId, accessActor(req));
    const rights = venuePermissions(access.permissions);
    if (permissions.length && !permissions.some((permission) => rights.has(permission))) {
        throw insufficientVenuePermission();
    }
}

export function requireResourceScope(
    id: Scope, findVenue: ResourceScope, permissions: readonly string[] = [], explicitVenue?: Scope,
) {
    return accessHandler(async (req, res, next) => {
        const selected = await findVenue(accessIdentifier.parse(id(req)));
        if (!selected) throw venueAccessNotFound();
        const declared = explicitVenue?.(req);
        if (declared !== undefined && declared !== selected) throw venueAccessNotFound();
        await assertVenueScope(req, selected, permissions);
        res.setHeader("Cache-Control", "no-store");
        next();
    });
}

export async function proposalVenue(proposalId: string) {
    const lookup = proposalPublicLookup(proposalId);
    if (!lookup) return null;
    const proposal = await prisma.proposal.findUnique({
        where: lookup.kind === "id" ? { id: lookup.id } : { publicCode: lookup.code },
        select: { venueId: true },
    });
    return proposal?.venueId;
}
