import { readFileSync } from "fs";
import { resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PartnerLinkError } from "../../functions/partner-link";
import { PrismaPartnerRepository } from "./partner-in-prisma-repository";

const root = resolve(__dirname, "../../..");
const schemaSql = readFileSync(
    resolve(root, "prisma/migrations/20261209180000_partner_foundation/migration.sql"),
    "utf8",
);

const proposals = [
    { id: "p1", venueId: "A", totalAmount: 1000 },
    { id: "p2", venueId: "A", totalAmount: 250.5 },
    { id: "p3", venueId: "B", totalAmount: 80 },
];
const contacts = [
    { id: "cA", venueId: "A" },
    { id: "cB", venueId: "B" },
];

function sameBytes(left: unknown, right: unknown): boolean {
    return Buffer.isBuffer(left) && Buffer.isBuffer(right) && left.equals(right);
}

function store() {
    const partnerships: Record<string, unknown>[] = [];
    const referrals: Record<string, unknown>[] = [];
    const submissions: Record<string, unknown>[] = [];
    const proposalUpdate = { calls: 0 };
    const prisma = {
        proposal: {
            count: async ({ where }: { where: { venueId?: string } }) =>
                proposals.filter((row) => !where.venueId || row.venueId === where.venueId).length,
            aggregate: async ({ where }: { where: { venueId?: string } }) => ({
                _sum: {
                    totalAmount: proposals
                        .filter((row) => !where.venueId || row.venueId === where.venueId)
                        .reduce((sum, row) => sum + row.totalAmount, 0),
                },
            }),
            findUnique: async ({ where }: { where: { id: string } }) =>
                proposals.find((row) => row.id === where.id) ?? null,
            update: async () => {
                proposalUpdate.calls += 1;
            },
        },
        contact: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                contacts.find((row) => row.id === where.id) ?? null,
        },
        partnership: {
            findFirst: async ({ where }: { where: { venueId: string; contactId: string } }) =>
                partnerships.find((row) => row.venueId === where.venueId && row.contactId === where.contactId) ?? null,
            findUnique: async ({ where }: { where: { id?: string; publicDigest?: Buffer } }) =>
                partnerships.find((row) =>
                    (where.id && row.id === where.id) || sameBytes(row.publicDigest, where.publicDigest)) ?? null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const row = { id: `part-${partnerships.length + 1}`, ...data };
                partnerships.push(row);
                return row;
            },
        },
        referral: {
            findUnique: async ({ where }: { where: { proposalId: string } }) =>
                referrals.find((row) => row.proposalId === where.proposalId) ?? null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                referrals.push({ id: `ref-${referrals.length + 1}`, ...data });
                return referrals[referrals.length - 1];
            },
        },
        partnerSubmission: {
            findFirst: async ({ where }: { where: { venueId: string; keyHash: Buffer } }) =>
                submissions.find((row) => row.venueId === where.venueId && sameBytes(row.keyHash, where.keyHash)) ?? null,
            findUnique: async ({ where }: { where: { proposalId: string } }) =>
                submissions.find((row) => row.proposalId === where.proposalId) ?? null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                submissions.push(data);
                return data;
            },
        },
    };
    return {
        repository: new PrismaPartnerRepository(prisma as unknown as PrismaClient),
        partnerships,
        proposalUpdate,
    };
}

describe("fundação de parceria", () => {
    const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
    const previousWrites = process.env.PARTNER_WRITES_ENABLED;

    afterEach(() => {
        if (previousAccess === undefined) delete process.env.PARTNER_ACCESS_ENABLED;
        else process.env.PARTNER_ACCESS_ENABLED = previousAccess;
        if (previousWrites === undefined) delete process.env.PARTNER_WRITES_ENABLED;
        else process.env.PARTNER_WRITES_ENABLED = previousWrites;
    });

    it("C30: o esquema novo não reescreve pedido antigo nem soma comercial", async () => {
        expect(schemaSql).toMatch(/CREATE TABLE `partnership`/);
        expect(schemaSql).not.toMatch(/on delete cascade/i);
        expect(schemaSql).not.toMatch(/foreign key/i);
        expect(schemaSql).not.toMatch(/\b(update|insert|delete|alter table)\b/i);

        process.env.PARTNER_ACCESS_ENABLED = "true";
        process.env.PARTNER_WRITES_ENABLED = "true";
        const { repository, partnerships, proposalUpdate } = store();
        const before = await repository.measureCommercial();
        expect(before).toEqual({ count: 3, totalAmount: 1330.5 });

        await repository.createPartnership({ venueId: "A", contactId: "cA", publicCode: "casa-a" });
        await repository.createPartnership({ venueId: "B", contactId: "cB", publicCode: "casa-b" });
        const partnershipA = partnerships[0];
        expect(partnerships.every((row) => row.enabled === false)).toBe(true);
        partnershipA.enabled = true;
        await repository.createReferral({
            venueId: "A",
            partnershipId: String(partnershipA.id),
            proposalId: "p1",
            rateBps: 1000,
            rateVersion: 1,
            partnerLabel: "Parceiro A",
            attributedAt: new Date("2026-12-09T15:00:00.000Z"),
        });

        expect(await repository.measureCommercial()).toEqual(before);
        expect(proposalUpdate.calls).toBe(0);
        expect(partnerships).toHaveLength(2);
        expect(partnerships[1].enabled).toBe(false);
    });

    it("rejeita vínculo duplicado e cruzado entre os dois espaços", async () => {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        process.env.PARTNER_WRITES_ENABLED = "true";
        const { repository, partnerships } = store();
        await repository.createPartnership({ venueId: "A", contactId: "cA", publicCode: "casa-a" });

        await expect(repository.createPartnership({
            venueId: "A",
            contactId: "cA",
            publicCode: "outro",
        })).rejects.toMatchObject({ code: "DUPLICATE" });
        await expect(repository.createPartnership({
            venueId: "A",
            contactId: "cB",
            publicCode: "cruzado",
        })).rejects.toBeInstanceOf(PartnerLinkError);
        await expect(repository.createReferral({
            venueId: "B",
            partnershipId: String(partnerships[0].id),
            proposalId: "p3",
            rateBps: 1000,
            rateVersion: 1,
            partnerLabel: "Cruzado",
            attributedAt: new Date("2026-12-09T15:00:00.000Z"),
        })).rejects.toMatchObject({ code: "CROSS_VENUE" });
        await expect(repository.createSubmission({
            venueId: "B",
            proposalId: "p1",
            keyHash: Buffer.alloc(32, 1),
            requestHash: Buffer.alloc(32, 2),
            outcome: "CREATED",
            response: { email: "a@b.c" },
        })).rejects.toMatchObject({ code: "PII" });
    });

    it("desativação impede indicação nova e não apaga o saldo", async () => {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        process.env.PARTNER_WRITES_ENABLED = "true";
        const { repository, partnerships } = store();
        await repository.createPartnership({ venueId: "A", contactId: "cA", publicCode: "casa-a" });
        const partnership = partnerships[0];
        partnership.enabled = true;
        await repository.createReferral({
            venueId: "A",
            partnershipId: String(partnership.id),
            proposalId: "p1",
            rateBps: 0,
            rateVersion: 1,
            partnerLabel: "Parceiro A",
            attributedAt: new Date("2026-12-09T15:00:00.000Z"),
        });
        partnership.enabled = false;
        await expect(repository.createReferral({
            venueId: "A",
            partnershipId: String(partnership.id),
            proposalId: "p2",
            rateBps: 0,
            rateVersion: 1,
            partnerLabel: "Parceiro A",
            attributedAt: new Date("2026-12-09T16:00:00.000Z"),
        })).rejects.toMatchObject({ code: "DISABLED" });
        expect(partnership.publicCode).toBe("casa-a");
    });

    it("mantém a escrita desligada por padrão", async () => {
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        const { repository } = store();
        await expect(repository.createPartnership({
            venueId: "A",
            contactId: "cA",
            publicCode: "casa-a",
        })).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    });
});
