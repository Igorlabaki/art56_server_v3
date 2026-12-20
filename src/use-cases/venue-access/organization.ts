import { Prisma, PrismaClient } from "@prisma/client";
import { appendVenueAudit } from "../venue-audit/store";
import { changeVenueAccessInTransaction, requireRemainingManager } from "./manage";
import type { TeamChoice } from "./team";
import {
    EDIT_ORG_PERMISSIONS, lockAccessOrganization, MANAGE_VENUE_ACCESS, requireOrganizationRights,
    VenueAccessError, venueAccessNotFound, venuePermissions,
} from "./policy";

export async function editAccessOrganization<T>(
    db: PrismaClient, organizationId: string, actor: string, operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
    return db.$transaction(async (tx) => {
        await lockAccessOrganization(tx, organizationId);
        await requireOrganizationRights(tx, organizationId, actor, "edit");
        return operation(tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function requireRemainingOrganizationAdmin(
    tx: Prisma.TransactionClient, organizationId: string, membershipId: string, current: string | null | undefined,
) {
    if (!venuePermissions(current).has(EDIT_ORG_PERMISSIONS)) return;
    const other = await tx.userOrganizationPermission.findMany({
        where: { userOrganizationId: { not: membershipId }, userOrganization: { organizationId } },
        select: { permissions: true },
    });
    if (!other.some((row) => venuePermissions(row.permissions).has(EDIT_ORG_PERMISSIONS))) {
        throw new VenueAccessError(409, "ORGANIZATION_LAST_ADMIN", "A organização precisa manter um administrador de acessos.");
    }
}

export async function removeOrganizationMember(db: PrismaClient, membershipId: string, actor: string) {
    const existing = await db.userOrganization.findUnique({ where: { id: membershipId }, select: { organizationId: true } });
    if (!existing) throw venueAccessNotFound();
    return editAccessOrganization(db, existing.organizationId, actor, async (tx) => {
        const membership = await tx.userOrganization.findUnique({
            where: { id: membershipId },
            include: { userVenuePermissions: true, userOrganizationPermission: true },
        });
        if (!membership) throw venueAccessNotFound();
        const { organizationId, userId } = membership;
        await requireRemainingOrganizationAdmin(tx, organizationId, membershipId, membership.userOrganizationPermission?.permissions);
        for (const link of membership.userVenuePermissions) {
            const before = venuePermissions(link.permissions);
            if (before.has(MANAGE_VENUE_ACCESS)) {
                await requireRemainingManager(tx, link.venueId, organizationId, membershipId);
            }
            await tx.venueAccessAudit.create({
                data: { venueId: link.venueId, organizationId, actorUserId: actor, targetUserId: userId, action: "revoke", before: JSON.stringify([...before]) },
            });
            await appendVenueAudit(tx, {
                venueId: link.venueId, actorId: actor, category: "ACCESS", origin: "ORGANIZATION",
                action: "ACCESS_REVOKED", resourceType: "MEMBER", resourceId: userId,
                changes: [{ field: "permissions", before: [...before].join(", "), after: null }],
            });
        }
        return tx.userOrganization.delete({ where: { id: membershipId } });
    });
}

export async function updateOrganizationVenueAccess(
    db: PrismaClient, membershipId: string, actor: string, changes: Array<{ venueId: string; permissions: string[]; team?: TeamChoice }>,
) {
    const membership = await db.userOrganization.findUnique({ where: { id: membershipId } });
    if (!membership) throw venueAccessNotFound();
    return editAccessOrganization(db, membership.organizationId, actor, async (tx) => {
        for (const { venueId, permissions, team } of changes) {
            const existing = await tx.userVenuePermission.findUnique({
                where: { userOrganizationId_venueId: { userOrganizationId: membershipId, venueId } },
                select: { id: true },
            });
            await changeVenueAccessInTransaction(tx, {
                venueId, organizationId: membership.organizationId, userId: membership.userId, actor, mode: "organization",
                team,
                change: { action: existing ? "edit" : "grant", permissions },
            });
        }
        return tx.userOrganization.findUnique({
            where: { id: membershipId },
            include: { user: { select: { id: true, username: true, email: true, avatarUrl: true } }, organization: true,
                userVenuePermissions: { include: { userOrganization: { select: { organizationId: true } } } },
                userOrganizationPermission: true },
        });
    });
}
