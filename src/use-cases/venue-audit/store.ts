import type { Prisma } from "@prisma/client";

export type AuditChange = {
    field: string;
    before: Prisma.InputJsonValue | null;
    after: Prisma.InputJsonValue | null;
};

export async function appendVenueAudit(
    db: Prisma.TransactionClient,
    entry: Omit<Prisma.VenueAuditEventUncheckedCreateInput, "changes" | "result"> & { changes: AuditChange[] },
) {
    await db.venueAuditEvent.create({ data: { ...entry, result: "APPLIED" } });
}
