import { PrismaClient } from "@prisma/client";
import { firstSellerActivation } from "../src/use-cases/sellers/seller-activation";

const db = new PrismaClient();
const apply = process.argv.includes("--apply");

async function backfill() {
    let after: string | undefined;
    let withEvidence = 0;
    let unresolved = 0;
    let updated = 0;
    for (;;) {
        const rows: { id: string; venueId: string }[] = await db.partnership.findMany({
            where: { sellerManaged: true, sellerActivatedAt: null, id: { gt: after } },
            select: { id: true, venueId: true },
            orderBy: { id: "asc" },
            take: 100,
        });
        if (!rows.length) break;
        for (const row of rows) {
            const activatedAt = await firstSellerActivation(db, row.venueId, row.id);
            if (!activatedAt) {
                unresolved += 1;
                continue;
            }
            withEvidence += 1;
            if (apply) {
                const write = await db.partnership.updateMany({
                    where: { id: row.id, venueId: row.venueId, sellerActivatedAt: null },
                    data: { sellerActivatedAt: activatedAt },
                });
                updated += write.count;
            }
        }
        after = rows.at(-1)?.id;
    }
    console.info(JSON.stringify({ apply, withEvidence, unresolved, updated }));
}

void backfill().catch(() => {
    console.error("Falha ao conciliar as datas de ativação.");
    process.exitCode = 1;
}).finally(() => db.$disconnect());
