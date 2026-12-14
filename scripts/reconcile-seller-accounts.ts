import { Prisma, PrismaClient } from "@prisma/client";
import { claimLegacySeller } from "../src/use-cases/sellers/seller-account";

async function main() {
    const args = process.argv.slice(2);
    const input = process.env.SELLER_RECONCILE_DATABASE_URL;
    if (!input || new URL(input).protocol !== "mysql:") throw new Error("Configure SELLER_RECONCILE_DATABASE_URL explicitamente.");
    const db = new PrismaClient({ datasourceUrl: input });
    try {
        if (args.includes("--prune-rate")) {
            const bucket = { lt: new Date(Date.now() - 2 * 86400000) };
            const count = args.includes("--apply") ? (await db.sellerMarketRate.deleteMany({ where: { bucket } })).count :
                await db.sellerMarketRate.count({ where: { bucket } });
            console.log(JSON.stringify({ mode: args.includes("--apply") ? "apply" : "dry-run", expiredBuckets: count }));
            return;
        }
        const apply = args.includes("--apply");
        const after = args.find((arg) => arg.startsWith("--after="))?.slice(8) || undefined;
        const limit = Number(args.find((arg) => arg.startsWith("--limit="))?.slice(8) ?? "50");
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("Limite permitido de 1 a 500.");
        const rows = await db.partnership.findMany({
            where: { sellerManaged: true, sellerAccountId: null, id: after ? { gt: after } : undefined },
            orderBy: { id: "asc" }, take: limit + 1,
            select: { id: true, venueId: true, sellerName: true, sellerGoogleId: true, sellerAccountId: true, sellerEmail: true },
        });
        const counts = { eligible: 0, linked: 0, missingSubject: 0, missingContact: 0, conflicts: 0 };
        const batch = rows.slice(0, limit);
        for (const row of batch) {
            if (!row.sellerGoogleId) { counts.missingSubject++; continue; }
            const googleSubject = Buffer.from(row.sellerGoogleId, "utf8");
            const existing = await db.sellerAccount.findUnique({ where: { googleSubject }, select: { id: true } });
            const email = row.sellerEmail?.trim().toLowerCase();
            if (!existing && (!email || email.length > 254 || !email.includes("@"))) { counts.missingContact++; continue; }
            if (existing && await db.partnership.findUnique({
                where: { venueId_sellerAccountId: { venueId: row.venueId, sellerAccountId: existing.id } }, select: { id: true },
            })) { counts.conflicts++; continue; }
            counts.eligible++;
            if (!apply) continue;
            try {
                const account = existing ?? await db.sellerAccount.upsert({
                    where: { googleSubject },
                    create: { googleSubject, email: email!, displayName: row.sellerName },
                    update: {},
                    select: { id: true },
                });
                if (await claimLegacySeller(db, row, account.id, row.sellerGoogleId)) counts.linked++;
                else counts.conflicts++;
            } catch (error) {
                if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
                counts.conflicts++;
            }
        }
        console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", inspected: batch.length, ...counts,
            next: rows.length > limit ? batch[batch.length - 1].id : null }));
    } finally {
        await db.$disconnect();
    }
}
void main().catch((error: unknown) => {
    console.error(JSON.stringify({ status: "error", code: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : "RECONCILIATION_FAILED" }));
    process.exitCode = 1;
});
