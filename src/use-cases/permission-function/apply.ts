import { Prisma, type PrismaClient } from "@prisma/client";
import { changeVenueAccessInTransaction } from "../venue-access/manage";
import type { TeamChoice } from "../venue-access/team";
import {
    MANAGE_VENUE_ACCESS, VenueAccessError, allowedDelegation, insufficientVenuePermission,
    requireOrganizationRights, venueAccessNotFound, venueMembership, venuePermissions,
} from "../venue-access/policy";

type ApplyInput = {
    venueId: string;
    userId: string;
    actor: string;
    functionId: string;
    mode: "venue" | "organization";
    expectedRevision?: string;
    team?: TeamChoice;
};

export async function applyPermissionFunction(db: PrismaClient, input: ApplyInput) {
    return db.$transaction((tx) => applyPermissionFunctionInTransaction(tx, input), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
}

export async function applyPermissionFunctionInTransaction(tx: Prisma.TransactionClient, input: ApplyInput) {
    const venue = await tx.venue.findUnique({ where: { id: input.venueId }, select: { id: true, organizationId: true } });
    if (!venue) throw venueAccessNotFound();
    const permissionFunction = await (tx as Prisma.TransactionClient & {
        permissionFunction: { findFirst(args: { where: { id: string; organizationId: string } }): Promise<{ id: string; name: string; permissions: string } | null> };
    }).permissionFunction.findFirst({
        where: { id: input.functionId, organizationId: venue.organizationId },
    });
    if (!permissionFunction) throw venueAccessNotFound();
    const keys = [...venuePermissions(permissionFunction.permissions)];
    let requested = keys;
    let omitted: string[] = [];
    if (input.mode === "organization") {
        await requireOrganizationRights(tx, venue.organizationId, input.actor, "edit");
    } else {
        const membership = await venueMembership(tx, input.venueId, input.actor);
        if (!venuePermissions(membership.permissions).has(MANAGE_VENUE_ACCESS)) throw insufficientVenuePermission();
        const delegable = allowedDelegation(membership.permissions);
        omitted = keys.filter((key) => !delegable.includes(key));
        requested = keys.filter((key) => delegable.includes(key));
        if (requested.length === 0) {
            throw new VenueAccessError(403, "PERMISSION_FUNCTION_EMPTY", "Nenhuma permissão desta função pode ser concedida por você.");
        }
    }
    const current = await tx.userVenuePermission.findFirst({
        where: { venueId: input.venueId, userOrganization: { organizationId: venue.organizationId, userId: input.userId } },
        select: { id: true },
    });
    const saved = await changeVenueAccessInTransaction(tx, {
        venueId: input.venueId,
        userId: input.userId,
        actor: input.actor,
        organizationId: venue.organizationId,
        mode: input.mode,
        expectedRevision: input.expectedRevision,
        team: input.team,
        change: {
            action: current && !input.team ? "edit" : "grant",
            permissions: requested,
            role: permissionFunction.name,
        },
    });
    return { user: saved?.user ?? null, omitted };
}
