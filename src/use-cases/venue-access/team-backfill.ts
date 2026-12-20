import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ensureTeamContact, findTeamContact } from "./team";
import { lockAccessOrganization, venueAccessNotFound, VenueAccessError } from "./policy";

const id = z.string().min(1).max(191);
export const teamBackfillPlan = z.object({
    venueId: id,
    decisions: z.array(z.object({
        userId: id,
        accessId: id,
        revision: z.number().int().min(0),
        team: z.discriminatedUnion("mode", [
            z.object({ mode: z.literal("create") }).strict(),
            z.object({ mode: z.literal("existing"), contactId: id }).strict(),
        ]),
    }).strict()).max(1000),
}).strict().superRefine(({ decisions }, ctx) => {
    const users = new Set<string>();
    const contacts = new Set<string>();
    decisions.forEach(({ userId, team }, index) => {
        if (users.has(userId) || (team.mode === "existing" && contacts.has(team.contactId))) {
            ctx.addIssue({ code: "custom", path: ["decisions", index], message: "Conta ou contato repetido." });
        }
        users.add(userId);
        if (team.mode === "existing") contacts.add(team.contactId);
    });
});

type Plan = z.infer<typeof teamBackfillPlan>;

function normalize(value: string | null) {
    return value?.trim().toLowerCase() || "";
}

export async function previewTeamBackfill(db: PrismaClient, venueId: string) {
    const venue = await db.venue.findUnique({ where: { id: venueId }, select: { organizationId: true } });
    if (!venue) throw venueAccessNotFound();
    const [access, team] = await Promise.all([
        db.userVenuePermission.findMany({
            where: { venueId, userOrganization: { organizationId: venue.organizationId } },
            select: {
                id: true, accessRevision: true,
                userOrganization: { select: { userId: true, user: { select: { username: true, email: true } } } },
            },
            orderBy: { id: "asc" },
        }),
        db.contact.findMany({
            where: { venueId, type: "TEAM_MEMBER" },
            select: { id: true, name: true, email: true, linkedUserId: true, _count: { select: { eventScales: true } } },
            orderBy: { id: "asc" },
        }),
    ]);
    const existing = new Map(team.filter(({ linkedUserId }) => linkedUserId).map((contact) => [contact.linkedUserId, contact.id]));
    const directUsers = new Set(access.map(({ userOrganization }) => userOrganization.userId));
    const pending = access.flatMap(({ id: accessId, accessRevision: revision, userOrganization }) => {
        const { userId, user: { username, email } } = userOrganization;
        if (existing.has(userId)) return [];
        return [{
            userId, accessId, revision, name: username,
            candidates: team.flatMap((contact) => {
                if (contact.linkedUserId) return [];
                const emailMatch = Boolean(normalize(contact.email)) && normalize(contact.email) === normalize(email);
                const nameMatch = normalize(contact.name) === normalize(username);
                return emailMatch || nameMatch ? [{ contactId: contact.id, emailMatch, nameMatch }] : [];
            }),
        }];
    });
    return {
        venueId,
        totals: { accounts: access.length, team: team.length, withoutTeam: pending.length,
            withoutAccess: team.filter(({ linkedUserId }) => !linkedUserId || !directUsers.has(linkedUserId)).length },
        pending,
        team: team.map(({ id: contactId, name, linkedUserId, _count }) => ({
            contactId, name, linkedUserId, scaleReferences: _count.eventScales,
        })),
    };
}

export async function applyTeamBackfill(db: PrismaClient, plan: Plan) {
    const results: Array<{ userId: string; status: "applied" | "already-applied" | "pending"; contactId?: string; reason?: string }> = [];
    for (const decision of plan.decisions) {
        try {
            const result = await db.$transaction(async (tx) => {
                const venue = await tx.venue.findUnique({ where: { id: plan.venueId }, select: { organizationId: true } });
                if (!venue) throw venueAccessNotFound();
                await lockAccessOrganization(tx, venue.organizationId);
                const access = await tx.userVenuePermission.findFirst({
                    where: {
                        id: decision.accessId, venueId: plan.venueId, accessRevision: decision.revision,
                        userOrganization: { organizationId: venue.organizationId, userId: decision.userId },
                    },
                    select: { userOrganization: { select: { user: { select: { username: true } } } } },
                });
                if (!access) throw new VenueAccessError(409, "ACCESS_CHANGED", "Acesso mudou desde a prévia.");
                const current = await findTeamContact(tx, plan.venueId, decision.userId);
                const contact = await ensureTeamContact(tx, plan.venueId, decision.userId, access.userOrganization.user.username, decision.team);
                return { status: current ? "already-applied" as const : "applied" as const, contactId: contact.id };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
            results.push({ userId: decision.userId, ...result });
        } catch (error) {
            const reason = error instanceof VenueAccessError ? error.code
                : error instanceof Prisma.PrismaClientKnownRequestError ? error.code : null;
            if (!reason || (!["P2002", "P2034"].includes(reason) && !(error instanceof VenueAccessError))) throw error;
            results.push({ userId: decision.userId, status: "pending", reason });
        }
    }
    return results;
}
