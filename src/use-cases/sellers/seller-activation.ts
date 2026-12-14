import type { Prisma } from "@prisma/client";

type ActivationAudit = { action: string; before: Prisma.JsonValue; after: Prisma.JsonValue; createdAt: Date };

function enabled(snapshot: Prisma.JsonValue): boolean | undefined {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return;
    return typeof snapshot.enabled === "boolean" ? snapshot.enabled : undefined;
}

export function sellerActivationFromAudit(audits: ActivationAudit[]): { date: Date | null; knownInactive: boolean } {
    let knownInactive = false;
    for (const audit of audits) {
        const after = enabled(audit.after);
        if (audit.action === "CREATE_SELLER") {
            if (after === true) return { date: audit.createdAt, knownInactive: false };
            knownInactive = after === false;
        } else if (audit.action === "UPDATE_SELLER" && knownInactive) {
            if (enabled(audit.before) !== false) return { date: null, knownInactive: false };
            if (after === true) return { date: audit.createdAt, knownInactive: false };
            if (after !== false) return { date: null, knownInactive: false };
        } else if (audit.action === "SELLER_APPLICATION_ACCEPTED") {
            const snapshot = audit.after;
            const created = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) && snapshot.createdPartnership === true;
            return { date: created || knownInactive ? audit.createdAt : null, knownInactive: false };
        }
    }
    return { date: null, knownInactive };
}

export async function firstSellerActivation(
    db: Pick<Prisma.TransactionClient, "partnerAudit">,
    venueId: string,
    partnershipId: string,
    firstEnableAt?: Date,
): Promise<Date | null> {
    const audits = await db.partnerAudit.findMany({
        where: { venueId, partnershipId, action: { in: ["CREATE_SELLER", "UPDATE_SELLER", "SELLER_APPLICATION_ACCEPTED"] } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { action: true, before: true, after: true, createdAt: true },
    });
    const evidence = sellerActivationFromAudit(audits);
    return evidence.date ?? (evidence.knownInactive ? firstEnableAt ?? null : null);
}
