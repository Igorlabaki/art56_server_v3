import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { PrismaPartnerAccessRepository } from "./partner-access-in-prisma-repository";
import { partnerCodeDigest } from "../../functions/partner-link";
import { readPartnerLedger, recordPartnerPayment } from "../../use-cases/partners/settlement";

const databaseUrl = process.env.SELLER_FIXTURE_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

function fixtureUrl(raw: string): string {
    const url = new URL(raw);
    if (url.protocol !== "mysql:" || !["localhost", "127.0.0.1"].includes(url.hostname)
        || !/^\/seller_fixture_[a-z0-9_]+$/.test(url.pathname)) {
        throw new Error("Use exclusivamente um banco descartável local seller_fixture_*.");
    }
    return url.toString();
}

async function applyMigration(prisma: PrismaClient, slug: string) {
    const sql = readFileSync(resolve("prisma", "migrations", slug, "migration.sql"), "utf8");
    const statements = sql.replace(/^\s*--.*$/gm, "").split(";").map((line) => line.trim()).filter(Boolean);
    for (const statement of statements) await prisma.$executeRawUnsafe(statement);
}

suite("migração de vendedor em MySQL descartável", () => {
    it("preserva a ficha anterior e aceita vários vendedores independentes e um parceiro vinculado", async () => {
        const prisma = new PrismaClient({ datasourceUrl: fixtureUrl(databaseUrl!) });
        vi.stubEnv("PARTNER_ACCESS_ENABLED", "true");
        vi.stubEnv("PARTNER_WRITES_ENABLED", "true");
        try {
            const tables = await prisma.$queryRaw<Array<{ present: bigint }>>`
                SELECT COUNT(*) AS present FROM information_schema.tables WHERE table_schema = DATABASE()
            `;
            expect(Number(tables[0].present), "Comece com um schema descartável vazio").toBe(0);
            await prisma.$executeRaw`
                CREATE TABLE contact (
                    id VARCHAR(191) PRIMARY KEY, venueId VARCHAR(191) NOT NULL,
                    name VARCHAR(191) NOT NULL, type VARCHAR(64) NOT NULL
                )
            `;
            await prisma.$executeRaw`
                INSERT INTO contact (id, venueId, name, type) VALUES
                ('legacy', 'venue-a', 'Nome anterior', 'SUPPLIER'),
                ('linked', 'venue-a', 'Parceiro da casa', 'SUPPLIER'),
                ('cross', 'venue-b', 'Parceiro de outra casa', 'SUPPLIER')
            `;
            await applyMigration(prisma, "20261209180000_partner_foundation");
            await prisma.$executeRaw`
                INSERT INTO partnership (id, venueId, contactId, enabled, rateBps, publicCode, publicDigest, updatedAt)
                VALUES ('commercial-id', 'venue-a', 'legacy', true, 1000, 'public-legado', ${partnerCodeDigest("public-legado")}, NOW(3))
            `;
            await prisma.$executeRaw`
                INSERT INTO referral (id, venueId, partnershipId, proposalId, rateBps, rateVersion, partnerLabel, attributedAt)
                VALUES ('ref-legada', 'venue-a', 'commercial-id', 'proposal-1', 1000, 0, 'Nome anterior', NOW(3))
            `;
            await prisma.$executeRaw`
                INSERT INTO partner_commission (id, venueId, referralId, cycle, basisCents, rateBps, dueCents, status, closedAt)
                VALUES ('comissao-legada', 'venue-a', 'ref-legada', 1, 1305000, 1000, 130500, 'DUE', NOW(3))
            `;
            await applyMigration(prisma, "20261210120000_independent_seller_identity");
            const repo = new PrismaPartnerAccessRepository(prisma);
            const common = { venueId: "venue-a", enabled: false, rateBps: null, actorId: "operador-sintetico" };
            async function create(code: string, contactId: string | null, sellerName: string) {
                return repo.createConfigured({ ...common, contactId, sellerName, publicCode: code, publicDigest: partnerCodeDigest(code) });
            }
            const one = await create("independente-um", null, "Pessoa independente A");
            const two = await create("independente-dois", null, "Pessoa independente B");
            expect(one.id).not.toBe(two.id);
            expect([one.contactId, two.contactId]).toEqual([null, null]);
            expect((await create("vinculado", "linked", "Nome comercial")).contactId).toBe("linked");
            await expect(create("vinculo-duplicado", "linked", "O mesmo parceiro")).rejects.toMatchObject({ code: "DUPLICATE" });
            await expect(create("vinculo-cruzado", "cross", "Outra casa")).rejects.toMatchObject({ code: "CROSS_VENUE" });
            expect(await repo.findPartnershipById("commercial-id")).toMatchObject({
                id: "commercial-id", contactId: "legacy", sellerName: "Nome anterior", publicCode: "public-legado", rateBps: 1000,
            });
            expect(await prisma.referral.findUnique({ where: { id: "ref-legada" } })).toMatchObject({ partnershipId: "commercial-id", rateBps: 1000 });
            expect(await prisma.partnerCommission.findUnique({ where: { id: "comissao-legada" } })).toMatchObject({ dueCents: 130500n, status: "DUE" });
            await prisma.$executeRaw`
                INSERT INTO referral (id, venueId, partnershipId, proposalId, rateBps, rateVersion, partnerLabel, attributedAt)
                VALUES ('ref-vendedor', 'venue-a', ${one.id}, 'proposal-2', 1000, 1, 'Pessoa independente A', NOW(3))
            `;
            await prisma.$executeRaw`
                INSERT INTO partner_commission (id, venueId, referralId, cycle, basisCents, rateBps, dueCents, status, closedAt)
                VALUES ('comissao-vendedor', 'venue-a', 'ref-vendedor', 1, 1305000, 1000, 130500, 'DUE', NOW(3))
            `;
            const args = {
                venueId: "venue-a", sellerId: one.id, commissionId: "comissao-vendedor", actorId: "operador-sintetico",
                expectedVersion: 0, amount: "130500", effectiveDate: "2026-12-10", now: new Date("2026-12-11T12:00:00Z"),
            };
            const concurrent = await Promise.allSettled([
                recordPartnerPayment(prisma, { ...args, idempotencyKey: "pagamento-um" }),
                recordPartnerPayment(prisma, { ...args, idempotencyKey: "pagamento-dois" }),
            ]);
            expect(concurrent.filter((result) => result.status === "fulfilled")).toHaveLength(1);
            expect(await prisma.partnerMovement.count({ where: { commissionId: args.commissionId } })).toBe(1);
            const ledger = await readPartnerLedger(prisma, { venueId: args.venueId, sellerId: one.id, now: args.now });
            expect(ledger.summary).toMatchObject({ paid: "130500", pending: "0" });
        } finally {
            vi.unstubAllEnvs();
            await prisma.$disconnect();
        }
    }, 30_000);
});
