import type { Prisma } from "@prisma/client";

export type AuditChange = {
    field: string;
    before: Prisma.InputJsonValue | null;
    after: Prisma.InputJsonValue | null;
};

export function venueAuditEnabled(venueId: string): boolean {
    return (process.env.VENUE_AUDIT_SPACE_IDS ?? "").split(",").some((id) => id.trim() === venueId);
}

export async function appendVenueAudit(
    db: Prisma.TransactionClient,
    entry: Omit<Prisma.VenueAuditEventUncheckedCreateInput, "changes" | "result"> & { changes: AuditChange[] },
) {
    if (!venueAuditEnabled(entry.venueId)) return;
    await db.venueAuditEvent.create({ data: { ...entry, result: "APPLIED" } });
}
