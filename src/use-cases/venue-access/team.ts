import type { Prisma } from "@prisma/client";
import { MANAGE_VENUE_ACCESS, VenueAccessError, venuePermissions } from "./policy";

export type TeamChoice = { mode: "existing"; contactId: string } | { mode: "create" };
export type TeamAccessStatus = "ADMIN" | "USER" | "NO_ACCESS";

export function teamAccessStatus(permissions: string | undefined): TeamAccessStatus {
    if (permissions === undefined) return "NO_ACCESS";
    return venuePermissions(permissions).has(MANAGE_VENUE_ACCESS) ? "ADMIN" : "USER";
}

export function findTeamContact(db: Prisma.TransactionClient, venueId: string, userId: string) {
    return db.contact.findUnique({
        where: { venueId_linkedUserId: { venueId, linkedUserId: userId } },
        select: { id: true, name: true, type: true },
    });
}

export async function ensureTeamContact(
    db: Prisma.TransactionClient, venueId: string, userId: string, name: string, choice?: TeamChoice,
) {
    const linked = await findTeamContact(db, venueId, userId);
    if (linked) {
        if (linked.type !== "TEAM_MEMBER" || (choice?.mode === "existing" && choice.contactId !== linked.id)) {
            throw new VenueAccessError(409, "VENUE_TEAM_CONFLICT", "A conta já tem outro vínculo de equipe.");
        }
        return { id: linked.id, name: linked.name };
    }
    if (!choice) {
        throw new VenueAccessError(409, "VENUE_TEAM_REQUIRED", "Escolha um membro da equipe ou confirme a criação de um novo cadastro.");
    }
    if (choice.mode === "create") {
        return db.contact.create({
            data: { name, venueId, linkedUserId: userId, type: "TEAM_MEMBER" },
            select: { id: true, name: true },
        });
    }
    const result = await db.contact.updateMany({
        where: { id: choice.contactId, venueId, type: "TEAM_MEMBER", linkedUserId: null },
        data: { linkedUserId: userId },
    });
    if (result.count !== 1) {
        throw new VenueAccessError(409, "VENUE_TEAM_UNAVAILABLE", "O membro escolhido não está disponível. Atualize a lista.");
    }
    return db.contact.findUniqueOrThrow({
        where: { id: choice.contactId }, select: { id: true, name: true },
    });
}
