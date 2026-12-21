import type { Prisma } from "@prisma/client";

export const MANAGE_VENUE_ACCESS = "MANAGE_VENUE_ACCESS";
export const EDIT_ORG_PERMISSIONS = "EDIT_ORG_PERMISSIONS";
export const VIEW_ORG_PERMISSIONS = "VIEW_ORG_PERMISSIONS";

export const delegablePermissions = [
    "VIEW_VENUE_INFO", "VIEW_VENUE_SITES", "VIEW_VENUE_PRICES", "VIEW_VENUE_EVENTS",
    "VIEW_VENUE_ANALYSIS", "VIEW_VENUE_CALENDAR", "VIEW_VENUE_CONTACTS", "VIEW_VENUE_SERVICES",
    "VIEW_VENUE_RULES", "VIEW_VENUE_AMENITIES", "VIEW_VENUE_PHOTOS", "VIEW_VENUE_TASKS",
    "VIEW_VENUE_EXPENSES", "VIEW_VENUE_PROPOSALS", "VIEW_VENUE_NOTIFICATIONS", "VIEW_VENUE_LOGS",
    "VIEW_PROPOSAL_INFO", "VIEW_PROPOSAL_DATES", "VIEW_PROPOSAL_HISTORY", "VIEW_PROPOSAL_SCHEDULE",
    "VIEW_PROPOSAL_PAYMENTS", "VIEW_PROPOSAL_DOCUMENTS", "VIEW_PROPOSAL_PERSONAL_INFO",
    "VIEW_PROPOSAL_ATTENDANCE_LIST", "EDIT_VENUE_EVENTS", "EDIT_VENUE_CALENDAR",
    "EDIT_VENUE_TASKS", "EDIT_VENUE_SERVICES", "EDIT_VENUE_RULES", "EDIT_VENUE_AMENITIES",
    "EDIT_VENUE_PHOTOS", "EDIT_VENUE_CONTACTS", "EDIT_PROPOSAL_SCHEDULE",
    "VIEW_VENUE_DOCUMENTATION", "EDIT_VENUE_DOCUMENTATION", "MANAGE_VENUE_DOCUMENTATION",
] as const;

export class VenueAccessError extends Error {
    constructor(public status: number, public code: string, message: string, public venueId?: string) {
        super(message);
    }
}

export function venuePermissions(csv: string | null | undefined): Set<string> {
    return new Set((csv ?? "").split(",").map((item) => item.trim()).filter(Boolean));
}

export function allowedDelegation(csv: string): string[] {
    const owned = venuePermissions(csv);
    return delegablePermissions.filter((permission) => owned.has(permission));
}

export function venueAccessDenied(venueId?: string): VenueAccessError {
    return new VenueAccessError(403, "VENUE_ACCESS_REVOKED", "Você não tem acesso a esta casa.", venueId);
}

export function insufficientVenuePermission(): VenueAccessError {
    return new VenueAccessError(403, "VENUE_PERMISSION_REQUIRED", "Você não tem permissão para esta ação.");
}

export function venueAccessNotFound(): VenueAccessError {
    return new VenueAccessError(404, "VENUE_ACCESS_NOT_FOUND", "Registro não encontrado.");
}

export async function organizationRights(db: Prisma.TransactionClient, organizationId: string, userId: string) {
    const membership = await db.userOrganization.findUnique({
        where: { userId_organizationId: { organizationId, userId } },
        select: { userOrganizationPermission: { select: { permissions: true } } },
    });
    return venuePermissions(membership?.userOrganizationPermission?.permissions);
}

export async function requireOrganizationRights(
    db: Prisma.TransactionClient, organizationId: string, userId: string, operation: "read" | "edit",
) {
    const rights = await organizationRights(db, organizationId, userId);
    if (!rights.has(EDIT_ORG_PERMISSIONS) && (operation === "edit" || !rights.has(VIEW_ORG_PERMISSIONS))) {
        throw insufficientVenuePermission();
    }
}

export async function venueMembership(db: Prisma.TransactionClient, venueId: string, userId: string) {
    const venue = await db.venue.findUnique({ where: { id: venueId }, select: { id: true, name: true, organizationId: true } });
    if (!venue) throw venueAccessNotFound();
    const membership = await db.userVenuePermission.findFirst({
        where: { venueId, userOrganization: { organizationId: venue.organizationId, userId } },
        select: { permissions: true },
    });
    if (!membership) throw venueAccessDenied(venueId);
    return { venue, permissions: membership.permissions };
}

export async function lockAccessOrganization(db: Prisma.TransactionClient, organizationId: string) {
    const rows = await db.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM organization WHERE id = ${organizationId} FOR UPDATE
    `;
    if (rows.length === 0) throw venueAccessNotFound();
}
