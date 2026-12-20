import { Prisma, PrismaClient } from "@prisma/client";
import { appendVenueAudit } from "../venue-audit/store";
import { ensureTeamContact, findTeamContact, type TeamChoice } from "./team";
import {
    allowedDelegation, EDIT_ORG_PERMISSIONS, insufficientVenuePermission, lockAccessOrganization,
    MANAGE_VENUE_ACCESS, organizationRights, requireOrganizationRights, VenueAccessError, venueAccessNotFound,
    venueMembership, venuePermissions,
    VIEW_ORG_PERMISSIONS,
} from "./policy";

const membershipView = {
    userId: true,
    user: { select: { username: true } },
    userOrganizationPermission: { select: { permissions: true } },
} satisfies Prisma.UserOrganizationSelect;

const rowInclude = { userOrganization: { select: membershipView } } satisfies Prisma.UserVenuePermissionInclude;
type Row = Prisma.UserVenuePermissionGetPayload<{ include: typeof rowInclude }>;
type Page = { cursor?: string; search?: string; limit: number };
type Change = { action: "grant" | "edit"; permissions: string[]; role?: string | null } | { action: "revoke" };
type AccessMode = "venue" | "organization";

const conflict = (message: string, code = "VENUE_ACCESS_CONFLICT") => new VenueAccessError(409, code, message);
const revision = (row: Row) => `"${row.id}:${row.accessRevision}"`;

function roleLabel(role: string | null | undefined): string | undefined {
    const label = role?.trim();
    return label ? label : undefined;
}

function protectedTarget(actor: string, row: Row): boolean {
    return row.userOrganization.userId === actor
        || venuePermissions(row.permissions).has(MANAGE_VENUE_ACCESS)
        || venuePermissions(row.userOrganization.userOrganizationPermission?.permissions).has(EDIT_ORG_PERMISSIONS);
}

function present(row: Row, actor: string) {
    const allowed = !protectedTarget(actor, row);
    return {
        userId: row.userOrganization.userId,
        name: row.userOrganization.user.username,
        role: roleLabel(row.role) ?? null,
        permissions: [...venuePermissions(row.permissions)],
        revision: revision(row),
        canEdit: allowed,
        canRevoke: allowed,
    };
}

async function localManager(db: Prisma.TransactionClient, venueId: string, actor: string) {
    const { venue, permissions } = await venueMembership(db, venueId, actor);
    if (!venuePermissions(permissions).has(MANAGE_VENUE_ACCESS)) throw insufficientVenuePermission();
    return { venue, delegablePermissions: allowedDelegation(permissions) };
}

function pageWhere({ cursor, search }: Page) {
    return { ...(cursor && { id: { gt: cursor } }), ...(search && { user: { username: { contains: search } } }) };
}

export async function listVenueAccess(db: Prisma.TransactionClient, venueId: string, actor: string, page: Page) {
    const { venue, delegablePermissions } = await localManager(db, venueId, actor);
    const rows = await db.userVenuePermission.findMany({
        where: {
            venueId, ...(page.cursor && { id: { gt: page.cursor } }),
            userOrganization: {
                organizationId: venue.organizationId,
                ...(page.search && { user: { username: { contains: page.search } } }),
            },
        },
        include: rowInclude, orderBy: { id: "asc" }, take: page.limit + 1,
    });
    const items = rows.slice(0, page.limit);
    const rights = await organizationRights(db, venue.organizationId, actor);
    const canCreateFunctions = rights.has(EDIT_ORG_PERMISSIONS);
    return {
        venue: { id: venue.id, name: venue.name, organizationId: venue.organizationId },
        delegablePermissions,
        canCreateFunctions,
        canViewFunctions: canCreateFunctions || rights.has(VIEW_ORG_PERMISSIONS),
        users: await withTeamContacts(db, venueId, items.map((row) => present(row, actor))),
        nextCursor: rows.length > page.limit ? items[items.length - 1].id : null,
    };
}

export async function listVenueAccessCandidates(db: Prisma.TransactionClient, venueId: string, actor: string, page: Page) {
    const { venue } = await localManager(db, venueId, actor);
    const rows = await db.userOrganization.findMany({
        where: {
            ...pageWhere(page), organizationId: venue.organizationId, userId: { not: actor },
            userVenuePermissions: { none: { venueId } },
            userOrganizationPermission: { isNot: { permissions: { contains: EDIT_ORG_PERMISSIONS } } },
        },
        select: { id: true, ...membershipView }, orderBy: { id: "asc" }, take: page.limit + 1,
    });
    const items = rows.slice(0, page.limit);
    return {
        users: await withTeamContacts(db, venueId, items.map((row) => ({ userId: row.userId, name: row.user.username }))),
        nextCursor: rows.length > page.limit ? items[items.length - 1].id : null,
    };
}

async function withTeamContacts<T extends { userId: string }>(db: Prisma.TransactionClient, venueId: string, users: T[]) {
    if (!users.length) return [];
    const contacts = await db.contact.findMany({
        where: { venueId, type: "TEAM_MEMBER", linkedUserId: { in: users.map(({ userId }) => userId) } },
        select: { id: true, name: true, linkedUserId: true },
    });
    const byUser = new Map(contacts.map(({ linkedUserId, id, name }) => [linkedUserId, { id, name }]));
    return users.map((user) => ({ ...user, teamContact: byUser.get(user.userId) ?? null }));
}

export async function listAvailableTeamContacts(db: Prisma.TransactionClient, venueId: string, actor: string, page: Page, mode: AccessMode, userId?: string) {
    let organizationId: string;
    if (mode === "venue") organizationId = (await localManager(db, venueId, actor)).venue.organizationId;
    else {
        const venue = await db.venue.findUnique({ where: { id: venueId }, select: { organizationId: true } });
        if (!venue) throw venueAccessNotFound();
        organizationId = venue.organizationId;
        await requireOrganizationRights(db, organizationId, actor, "edit");
    }
    const member = userId && await db.userOrganization.findUnique({
        where: { userId_organizationId: { userId, organizationId } }, select: { id: true },
    });
    if (userId && !member) throw venueAccessNotFound();
    const linked = userId ? await findTeamContact(db, venueId, userId) : null;
    const rows = await db.contact.findMany({
        where: {
            venueId, type: "TEAM_MEMBER", linkedUserId: null,
            ...(page.cursor && { id: { gt: page.cursor } }),
            ...(page.search && { name: { contains: page.search } }),
        },
        orderBy: { id: "asc" }, take: page.limit + 1, select: { id: true, name: true },
    });
    const contacts = rows.slice(0, page.limit);
    return {
        contacts, nextCursor: rows.length > page.limit ? contacts[contacts.length - 1].id : null,
        teamContact: linked?.type === "TEAM_MEMBER" ? { id: linked.id, name: linked.name } : null,
    };
}

export async function requireRemainingManager(
    db: Prisma.TransactionClient, venueId: string, organizationId: string, removingMembershipId: string,
) {
    const peers = await db.userVenuePermission.findMany({
        where: {
            venueId, userOrganizationId: { not: removingMembershipId },
            userOrganization: { organizationId },
        },
        select: { permissions: true },
    });
    if (!peers.some((row) => venuePermissions(row.permissions).has(MANAGE_VENUE_ACCESS))) {
        throw conflict("Conceda a gestão a outro usuário antes de remover o último responsável.", "VENUE_LAST_MANAGER");
    }
}

type ChangeVenueAccess = {
    venueId: string; actor: string; userId?: string; accessId?: string; organizationId?: string;
    expectedRevision?: string; mode: AccessMode; change: Change; team?: TeamChoice;
};

export async function changeVenueAccess(db: PrismaClient, input: ChangeVenueAccess) {
    return db.$transaction((tx) => changeVenueAccessInTransaction(tx, input), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
}

export async function changeVenueAccessInTransaction(tx: Prisma.TransactionClient, input: ChangeVenueAccess) {
    const { venueId, actor, mode, change } = input;
    if (!input.userId && !input.accessId) throw venueAccessNotFound();
    const venue = await tx.venue.findUnique({ where: { id: venueId }, select: { organizationId: true } });
    if (!venue || (input.organizationId && input.organizationId !== venue.organizationId)) throw venueAccessNotFound();
    const { organizationId } = venue;
    await lockAccessOrganization(tx, organizationId);

    let delegable: string[] = [];
    if (mode === "organization") await requireOrganizationRights(tx, organizationId, actor, "edit");
    else delegable = (await localManager(tx, venueId, actor)).delegablePermissions;

    const current = await tx.userVenuePermission.findFirst({
        where: {
            venueId, ...(input.accessId && { id: input.accessId }),
            userOrganization: { organizationId, ...(input.userId && { userId: input.userId }) },
        },
        include: rowInclude,
    });
    if (current && mode === "venue" && protectedTarget(actor, current)) throw insufficientVenuePermission();
    if (mode === "venue" && input.userId === actor) throw insufficientVenuePermission();
    if (!current && change.action !== "grant") {
        if (mode === "venue" && change.action === "revoke") {
            const eligible = await tx.userOrganization.findUnique({
                where: { userId_organizationId: { userId: input.userId!, organizationId } }, select: { id: true },
            });
            if (eligible) return null;
        }
        throw venueAccessNotFound();
    }
    if (current && mode === "venue" && change.action !== "grant" && input.expectedRevision !== revision(current)) {
        throw conflict("O acesso mudou. Atualize a lista e tente novamente.");
    }
    const requested = change.action === "revoke" ? [] : [...new Set(change.permissions)];
    const before = [...venuePermissions(current?.permissions)];
    if (mode === "venue" && requested.some((permission) => !delegable.includes(permission))) {
        throw insufficientVenuePermission();
    }
    const after = mode === "venue" && change.action === "edit"
        ? [...before.filter((permission) => !delegable.includes(permission)), ...requested]
        : requested;
    if (change.action === "revoke" || !after.includes(MANAGE_VENUE_ACCESS)) {
        if (current && before.includes(MANAGE_VENUE_ACCESS)) {
            await requireRemainingManager(tx, venueId, organizationId, current.userOrganizationId);
        }
    }

    const target = current?.userOrganization ?? await tx.userOrganization.findUnique({
        where: { userId_organizationId: { userId: input.userId!, organizationId } }, select: membershipView,
    });
    if (!target) throw venueAccessNotFound();
    if (!current && mode === "venue"
        && venuePermissions(target.userOrganizationPermission?.permissions).has(EDIT_ORG_PERMISSIONS)) {
        throw insufficientVenuePermission();
    }
    const label = change.action === "revoke" ? undefined : roleLabel(change.role);
    if (change.action === "grant" && current) {
        const team = await findTeamContact(tx, venueId, target.userId);
        const samePermissions = before.length === after.length && before.every((permission) => after.includes(permission));
        if (team?.type === "TEAM_MEMBER" && samePermissions && (label === undefined || label === current.role)
            && (input.team?.mode !== "existing" || input.team.contactId === team.id)) {
            return { row: current, user: { ...present(current, actor), teamContact: { id: team.id, name: team.name } } };
        }
        throw conflict("Este usuário já tem acesso à casa. Atualize a lista para editar.");
    }
    const unchanged = current && change.action === "edit" && before.length === after.length
        && before.every((permission) => after.includes(permission))
        && (label === undefined || label === current.role);
    if (unchanged) return { row: current, user: present(current, actor) };

    let saved: Row;
    let teamContact: { id: string; name: string } | undefined;
    switch (change.action) {
        case "grant":
            teamContact = await ensureTeamContact(tx, venueId, target.userId, target.user.username, input.team);
            saved = await tx.userVenuePermission.create({
                data: {
                    venue: { connect: { id: venueId } }, role: label, permissions: after.join(","),
                    userOrganization: { connect: { userId_organizationId: { userId: target.userId, organizationId } } },
                },
                include: rowInclude,
            });
            break;
        case "edit":
            saved = await tx.userVenuePermission.update({
                where: { id: current!.id },
                data: { permissions: after.join(","), role: label, accessRevision: { increment: 1 } },
                include: rowInclude,
            });
            break;
        case "revoke":
            saved = await tx.userVenuePermission.delete({ where: { id: current!.id }, include: rowInclude });
    }
    await tx.venueAccessAudit.create({
        data: {
            venueId, organizationId, actorUserId: actor, targetUserId: target.userId, action: change.action,
            before: current ? JSON.stringify(before) : null,
            after: change.action === "revoke" ? null : JSON.stringify(after),
        },
    });
    await appendVenueAudit(tx, {
        venueId, actorId: actor, category: "ACCESS",
        origin: mode === "organization" ? "ORGANIZATION" : "PANEL",
        action: change.action === "grant" ? "ACCESS_GRANTED" : change.action === "revoke" ? "ACCESS_REVOKED" : "ACCESS_UPDATED",
        resourceType: "MEMBER", resourceId: target.userId,
        changes: [
            { field: "permissions", before: current ? before.join(", ") : null, after: change.action === "revoke" ? null : after.join(", ") },
            { field: "role", before: current?.role ?? null, after: change.action === "revoke" ? null : saved.role },
        ],
    });
    return { row: saved, user: { ...present(saved, actor), ...(teamContact && { teamContact }) } };
}
