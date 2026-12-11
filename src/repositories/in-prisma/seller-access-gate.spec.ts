import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Prisma } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../services/prisma-client", () => ({ default: {} }));
import { PartnerLinkError } from "../../functions/partner-link";
import { PARTNER_DENIED } from "../../functions/partner-permissions";
import { partnerAccess } from "../../middleware/partnerAccess";
import { sellerFailure } from "../../router/sellers";
import { PartnerAccessService } from "../../use-cases/partners/access";
import { PrismaPartnerAccessRepository } from "./partner-access-in-prisma-repository";

type SellerRow = {
    id: string;
    venueId: string;
    contactId: string | null;
    sellerName: string;
    sellerManaged: boolean;
    enabled: boolean;
    rateBps: number;
    publicCode: string;
    version: number;
    accessVersion: number;
    secretHash: Buffer | null;
    revokedAt: Date | null;
};

function sellerRow(secretHash: Buffer | null = null): SellerRow {
    return {
        id: "seller-1",
        venueId: "venue-a",
        contactId: null,
        sellerName: "Marina",
        sellerManaged: true,
        enabled: true,
        rateBps: 1000,
        publicCode: "codigo-publico",
        version: 2,
        accessVersion: 0,
        secretHash,
        revokedAt: null,
    };
}

function memoryPrisma(row: SellerRow) {
    let reads = 0;
    const client = {
        partnership: {
            findUnique: async () => {
                reads += 1;
                return row;
            },
            updateMany: async ({ data }: { data: { secretHash?: Buffer | null; revokedAt?: Date | null } }) => {
                if ("secretHash" in data) row.secretHash = data.secretHash ?? null;
                if ("revokedAt" in data) row.revokedAt = data.revokedAt ?? null;
                row.version += 1;
                row.accessVersion += 1;
                return { count: 1 };
            },
        },
        portalSession: { updateMany: async () => ({ count: 0 }) },
        partnerAudit: {
            create: async () => ({ id: "audit-1" }),
            findFirst: async () => ({ after: { expiresAt: "2099-01-01T00:00:00.000Z" } }),
        },
    };
    return { client, reads: () => reads };
}

function credentialInput(secret = Buffer.alloc(32, 4)) {
    return {
        id: "seller-1",
        expectedVersion: 2,
        secretHash: secret,
        expiresAt: "2099-01-01T00:00:00.000Z",
        actorId: "gestor",
    };
}

describe("emissão de acesso do vendedor sem a trava de parceria", () => {
    const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
    const previousWrites = process.env.PARTNER_WRITES_ENABLED;

    afterEach(() => {
        if (previousAccess === undefined) delete process.env.PARTNER_ACCESS_ENABLED;
        else process.env.PARTNER_ACCESS_ENABLED = previousAccess;
        if (previousWrites === undefined) delete process.env.PARTNER_WRITES_ENABLED;
        else process.env.PARTNER_WRITES_ENABLED = previousWrites;
    });

    it("grava o segredo do vendedor com as duas variáveis apagadas e a parceria continua travada", async () => {
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        const row = sellerRow();
        const db = memoryPrisma(row);
        const sellerRepo = new PrismaPartnerAccessRepository(db.client as never, { partnerWriteGate: false });
        const issued = await new PartnerAccessService(sellerRepo, () => new Date("2026-12-11T12:00:00.000Z")).issueSeller({
            venueId: "venue-a",
            sellerId: "seller-1",
            actorId: "gestor",
            rotate: false,
            expectedVersion: 2,
        });
        expect(issued.secret.length).toBeGreaterThan(10);
        expect(issued.version).toBe(3);
        expect(row.secretHash).toBeInstanceOf(Buffer);

        const held = sellerRow();
        const blocked = memoryPrisma(held);
        const partnerRepo = new PrismaPartnerAccessRepository(blocked.client as never);
        await expect(partnerRepo.rotateSecret(credentialInput())).rejects.toMatchObject({ code: "WRITES_DISABLED" });
        await expect(sellerRepo.createConfigured({
            venueId: "venue-a",
            contactId: null,
            sellerName: "Outra",
            publicCode: "outro",
            publicDigest: Buffer.alloc(32, 2),
            enabled: true,
            rateBps: 1000,
            actorId: "gestor",
        })).rejects.toMatchObject({ code: "WRITES_DISABLED" });
        expect(blocked.reads()).toBe(0);

        const busy = sellerRow(Buffer.alloc(32, 9));
        const busyDb = memoryPrisma(busy);
        const busyRepo = new PrismaPartnerAccessRepository(busyDb.client as never, { partnerWriteGate: false });
        const busyService = new PartnerAccessService(busyRepo, () => new Date("2026-12-11T12:00:00.000Z"));
        await expect(busyService.issueSeller({
            venueId: "venue-a",
            sellerId: "seller-1",
            actorId: "gestor",
            rotate: false,
            expectedVersion: 2,
        })).rejects.toMatchObject({ errorCode: "CONFIRM_ROTATION" });
        const rotated = await busyService.issueSeller({
            venueId: "venue-a",
            sellerId: "seller-1",
            actorId: "gestor",
            rotate: true,
            expectedVersion: 2,
        });
        expect(rotated.secret).not.toBe(issued.secret);

        const denied = { statusCode: 0, body: undefined as unknown, status: vi.fn(), json: vi.fn() };
        denied.status.mockImplementation((code: number) => {
            denied.statusCode = code;
            return denied;
        });
        denied.json.mockImplementation((body: unknown) => {
            denied.body = body;
            return denied;
        });
        const next = vi.fn();
        await partnerAccess("manage", {
            venue: { findUnique: async () => ({ organizationId: "org-1" }) },
            userVenuePermission: { findFirst: async () => ({ permissions: "MANAGE_PARTNERS" }) },
        })({ params: { venueId: "venue-a" }, user: { id: "user-1" } } as never, denied as never, next);
        expect(denied.statusCode).toBe(403);
        expect(denied.body).toEqual({ message: PARTNER_DENIED });
        expect(next).not.toHaveBeenCalled();

        const sellers = readFileSync(resolve(__dirname, "../../router/sellers.ts"), "utf8");
        const partners = readFileSync(resolve(__dirname, "../../router/partners.ts"), "utf8");
        expect(sellers).toContain("partnerWriteGate: false");
        expect(partners).not.toContain("partnerWriteGate: false");
    });

    it("a frase de parceiro já vinculado não cobre a trava de escrita", () => {
        expect(sellerFailure(new PartnerLinkError("WRITES_DISABLED"))).toEqual({
            status: 403,
            body: { message: "Acesso negado.", code: "WRITES_DISABLED" },
        });
        expect(sellerFailure(new PartnerLinkError("DUPLICATE"))).toEqual({
            status: 409,
            body: { message: "Já existe um vendedor vinculado a este parceiro." },
        });
        expect(sellerFailure(new Prisma.PrismaClientKnownRequestError("duplicado", {
            code: "P2002",
            clientVersion: "5.22.0",
        }))).toMatchObject({
            status: 409,
            body: { message: "Já existe um vendedor vinculado a este parceiro." },
        });
        expect(sellerFailure(new PartnerLinkError("CROSS_VENUE")).body.message).toBe("Não foi possível concluir a operação.");
    });
});
