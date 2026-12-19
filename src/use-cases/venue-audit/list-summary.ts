import type { Prisma, PrismaClient } from "@prisma/client";

const benefitFields = ["discountPercent", "discountAmountCents", "exemptGuestCount", "halfGuestCount", "extraHourCourtesyQuantity"];
const nestedBenefits = {
    services: { id: "serviceId", fields: ["courtesyQuantity", "halfQuantity"] },
    optionAdjustments: { id: "optionId", fields: benefitFields },
    optionPrices: { id: "optionId", fields: benefitFields },
};

function object(value: Prisma.JsonValue | undefined): Prisma.JsonObject | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

function benefit(value: Prisma.JsonValue | undefined) {
    return typeof value === "number" ? value : 0;
}

function benefitsByItem(value: Prisma.JsonValue | undefined, id: string, fields: string[]) {
    const entries = new Map<string, string>();
    if (Array.isArray(value)) {
        for (const item of value) {
            const row = object(item);
            if (!row || typeof row[id] !== "string") continue;
            const values = fields.map((field) => benefit(row[field]));
            if (values.some(Boolean)) entries.set(row[id] as string, values.join(","));
        }
    }
    return entries;
}

export function hasAuditBenefitChange(changes: Prisma.JsonValue) {
    if (!Array.isArray(changes)) return false;
    return changes.some((value) => {
        const change = object(value);
        if (!change || typeof change.field !== "string") return false;
        if (benefitFields.includes(change.field)) return benefit(change.before) !== benefit(change.after);
        const nested = nestedBenefits[change.field as keyof typeof nestedBenefits];
        if (!nested || !Object.prototype.hasOwnProperty.call(nestedBenefits, change.field)) return false;
        // Option prices on a publication are a snapshot, with no comparable prior prices.
        if (change.field === "optionPrices" && !Array.isArray(change.before)) return false;
        const before = benefitsByItem(change.before, nested.id, nested.fields);
        const after = benefitsByItem(change.after, nested.id, nested.fields);
        return before.size !== after.size || [...before].some(([id, amounts]) => after.get(id) !== amounts);
    });
}

export const emptyAuditSummary = { total: 0, discountsAndCourtesies: 0, otherCommercial: 0, denied: 0 };

export async function summarizeAudit(db: PrismaClient, where: Prisma.VenueAuditEventWhereInput, canContainCommercial: boolean) {
    const groups = await db.venueAuditEvent.groupBy({ by: ["result", "category"], where, _count: { _all: true } });
    const summary = { ...emptyAuditSummary };
    for (const { result, category, _count } of groups) {
        summary.total += _count._all;
        if (result === "DENIED") summary.denied += _count._all;
        if (result === "APPLIED" && category === "COMMERCIAL") summary.otherCommercial += _count._all;
    }
    if (!canContainCommercial || !summary.otherCommercial) return summary;

    const batchSize = 250;
    let position: { occurredAt: Date; id: string } | undefined;
    do {
        const rows: { id: string; occurredAt: Date; changes: Prisma.JsonValue }[] = await db.venueAuditEvent.findMany({
            where: {
                ...where, category: "COMMERCIAL", result: "APPLIED",
                ...(position && { OR: [
                    { occurredAt: { lt: position.occurredAt } },
                    { occurredAt: position.occurredAt, id: { lt: position.id } },
                ] }),
            },
            orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
            select: { id: true, occurredAt: true, changes: true },
            take: batchSize,
        });
        summary.discountsAndCourtesies += rows.filter(({ changes }) => hasAuditBenefitChange(changes)).length;
        position = rows.length === batchSize ? rows.at(-1) : undefined;
    } while (position);
    summary.otherCommercial -= summary.discountsAndCourtesies;
    return summary;
}
