import { describe, expect, it } from "vitest";
import { PartnerLinkError } from "../../functions/partner-link";
import { partnerCodeDigest } from "../../functions/partner-link";
import { partnerTokenDigest } from "../../functions/partner-credential";
import {
    PartnerAccessRepository,
    PartnerContactRow,
    PartnershipView,
    PortalSessionView,
} from "../../repositories/interface/partner-repository-interface";
import { PrismaContactRepository } from "../../repositories/in-prisma/contact-in-prisma-repository";
import { DeleteContactUseCase } from "../contact/delete-contact/use-case-delete-contact";
import { PartnerAccessService } from "./access";

const NOW = "2026-12-09T12:00:00.000Z";

type Row = {
    id: string;
    venueId: string;
    contactId: string;
    enabled: boolean;
    rateBps: number | null;
    publicCode: string;
    secretHash: Buffer | null;
    version: number;
    accessVersion: number;
    revokedAt: string | null;
    secretExpiresAt: string | null;
};

class MemoryPartnerAccess implements PartnerAccessRepository {
    contacts: PartnerContactRow[] = [];
    rows: Row[] = [];
    sessions: Array<PortalSessionView & { digest: Buffer }> = [];
    balances = new Map<string, number>();
    private seq = 0;

    async findContact(contactId: string) {
        return this.contacts.find((row) => row.id === contactId) ?? null;
    }

    async findPartnership(venueId: string, contactId: string) {
        const row = this.rows.find((item) => item.venueId === venueId && item.contactId === contactId);
        return row ? this.view(row) : null;
    }

    async findPartnershipById(id: string) {
        const row = this.rows.find((item) => item.id === id);
        return row ? this.view(row) : null;
    }

    async findBySecret(venueId: string, secretHash: Buffer) {
        const row = this.rows.find((item) => item.venueId === venueId && item.secretHash?.equals(secretHash));
        return row ? this.view(row) : null;
    }

    async createConfigured(input: {
        venueId: string;
        contactId: string;
        publicCode: string;
        publicDigest: Buffer;
        enabled: boolean;
        rateBps: number | null;
        actorId: string;
    }) {
        if (this.rows.some((row) => row.contactId === input.contactId || row.publicCode === input.publicCode)) {
            throw new PartnerLinkError("DUPLICATE");
        }
        partnerCodeDigest(input.publicCode);
        const row: Row = {
            id: `p-${this.seq += 1}`,
            venueId: input.venueId,
            contactId: input.contactId,
            enabled: input.enabled,
            rateBps: input.rateBps,
            publicCode: input.publicCode,
            secretHash: null,
            version: 1,
            accessVersion: 0,
            revokedAt: null,
            secretExpiresAt: null,
        };
        this.rows.push(row);
        return this.view(row);
    }

    async updateConfig(input: {
        id: string;
        expectedVersion: number;
        enabled: boolean;
        rateBps: number | null;
        actorId: string;
    }) {
        const row = this.rows.find((item) => item.id === input.id && item.version === input.expectedVersion);
        if (!row) return null;
        row.enabled = input.enabled;
        row.rateBps = input.rateBps;
        row.version += 1;
        return this.view(row);
    }

    async rotateSecret(input: {
        id: string;
        expectedVersion: number;
        secretHash: Buffer;
        expiresAt: string;
        actorId: string;
    }) {
        const row = this.rows.find((item) => item.id === input.id && item.version === input.expectedVersion);
        if (!row) return null;
        row.secretHash = input.secretHash;
        row.secretExpiresAt = input.expiresAt;
        row.revokedAt = null;
        row.accessVersion += 1;
        row.version += 1;
        this.sessions.forEach((session) => {
            if (session.partnershipId === row.id && !session.revokedAt) session.revokedAt = NOW;
        });
        return this.view(row);
    }

    async revokeSecret(input: {
        id: string;
        expectedVersion: number;
        actorId: string;
        revokedAt: string;
    }) {
        const row = this.rows.find((item) => item.id === input.id);
        if (!row || row.version !== input.expectedVersion) return "conflict" as const;
        if (!row.secretHash || row.revokedAt) return "already" as const;
        row.secretHash = null;
        row.revokedAt = input.revokedAt;
        row.secretExpiresAt = null;
        row.accessVersion += 1;
        this.sessions.forEach((session) => {
            if (session.partnershipId === row.id && !session.revokedAt) session.revokedAt = input.revokedAt;
        });
        return "revoked" as const;
    }

    async secretMatches(partnershipId: string, secretHash: Buffer) {
        const row = this.rows.find((item) => item.id === partnershipId);
        return Boolean(row?.secretHash && !row.revokedAt && row.secretHash.equals(secretHash));
    }

    async insertSession(input: {
        venueId: string;
        partnershipId: string;
        digest: Buffer;
        version: number;
        expiresAt: string;
    }) {
        this.sessions.push({ ...input, revokedAt: null });
    }

    async findSession(digest: Buffer) {
        const session = this.sessions.find((item) => item.digest.equals(digest));
        if (!session) return null;
        return {
            partnershipId: session.partnershipId,
            venueId: session.venueId,
            version: session.version,
            expiresAt: session.expiresAt,
            revokedAt: session.revokedAt,
        };
    }

    async countBalances(partnershipId: string) {
        return this.balances.get(partnershipId) ?? 0;
    }

    private view(row: Row): PartnershipView {
        const active = row.secretHash != null && row.revokedAt == null;
        return {
            id: row.id,
            venueId: row.venueId,
            contactId: row.contactId,
            enabled: row.enabled,
            rateBps: row.rateBps,
            publicCode: row.publicCode,
            version: row.version,
            accessVersion: row.accessVersion,
            hasSecret: active,
            revokedAt: row.revokedAt,
            secretExpiresAt: active ? row.secretExpiresAt : null,
        };
    }
}

function world() {
    const repo = new MemoryPartnerAccess();
    repo.contacts.push(
        { id: "supplier-a", venueId: "A", type: "SUPPLIER" },
        { id: "team-a", venueId: "A", type: "TEAM_MEMBER" },
        { id: "team-b", venueId: "B", type: "TEAM_MEMBER" },
        { id: "supplier-b", venueId: "B", type: "SUPPLIER" },
    );
    const service = new PartnerAccessService(repo, () => new Date(NOW));
    return { repo, service };
}

describe("configuração e acesso privado", () => {
    it("C01: habilita fornecedor da casa e nega equipe de outra casa", async () => {
        const { service } = world();
        const saved = await service.save({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            enabled: true,
            rateBps: 1000,
            expectedVersion: 0,
        });
        expect(saved).toMatchObject({ enabled: true, rateBps: 1000, version: 1 });
        const card = await service.get("A", "supplier-a");
        expect(Object.keys(card).sort()).toEqual(["enabled", "hasAccess", "publicCode", "rateBps", "version"]);
        expect(card.publicCode.length).toBeGreaterThan(10);
        expect(JSON.stringify(card)).not.toMatch(/secret|email|whatsapp|token/i);

        await expect(service.save({
            venueId: "A",
            contactId: "team-b",
            actorId: "gestor",
            enabled: true,
            rateBps: 1000,
            expectedVersion: 0,
        })).rejects.toMatchObject({ errorCode: "NOT_FOUND" });
        await expect(service.save({
            venueId: "A",
            contactId: "team-a",
            actorId: "gestor",
            enabled: true,
            rateBps: 1000,
            expectedVersion: 0,
        })).rejects.toMatchObject({ errorCode: "NOT_SUPPLIER", status: 422 });
        await expect(service.save({
            venueId: "A",
            contactId: "supplier-b",
            actorId: "gestor",
            enabled: true,
            rateBps: 1000,
            expectedVersion: 0,
        })).rejects.toMatchObject({ errorCode: "NOT_FOUND", status: 404 });
    });

    it("C02: rejeita taxa inválida e aceita zero sem dívida", async () => {
        const { repo, service } = world();
        const base = {
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            enabled: true,
            expectedVersion: 0,
        };
        await expect(service.save({ ...base, rateBps: null })).rejects.toMatchObject({ errorCode: "RATE_REQUIRED", status: 422 });
        await expect(service.save({ ...base, rateBps: -1 })).rejects.toMatchObject({ errorCode: "RATE_RANGE" });
        await expect(service.save({ ...base, rateBps: 10001 })).rejects.toMatchObject({ errorCode: "RATE_RANGE" });
        await expect(service.save({ ...base, rateBps: 1000.1 })).rejects.toMatchObject({ errorCode: "RATE_RANGE" });

        const saved = await service.save({ ...base, rateBps: 0 });
        expect(saved.rateBps).toBe(0);
        const row = repo.rows[0];
        repo.balances.set(row.id, 0);
        expect(await repo.countBalances(row.id)).toBe(0);
        expect(row.publicCode).toBeTruthy();
    });

    it("C03: rotação mata o segredo e as sessões anteriores e preserva o código público", async () => {
        const { repo, service } = world();
        const saved = await service.save({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            enabled: true,
            rateBps: 0,
            expectedVersion: 0,
        });
        const issued = await service.issue({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            rotate: false,
            expectedVersion: saved.version,
        });
        const publicCode = (await service.get("A", "supplier-a")).publicCode;
        const phoneA = await service.openSession("A", issued.secret);
        const phoneB = await service.openSession("A", issued.secret);
        expect(phoneA).toBeTruthy();
        expect(phoneB).toBeTruthy();
        expect(phoneA).not.toBe(phoneB);
        expect(await service.consultSession("A", phoneA!)).toBe(true);
        expect(await service.consultSession("A", phoneB!)).toBe(true);

        await expect(service.issue({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            rotate: false,
            expectedVersion: issued.version,
        })).rejects.toMatchObject({ errorCode: "CONFIRM_ROTATION" });
        expect(await service.consultSession("A", phoneA!)).toBe(true);

        await service.revoke({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            expectedVersion: issued.version,
        });
        await service.revoke({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            expectedVersion: issued.version,
        });
        expect(await service.consultSession("A", phoneA!)).toBe(false);
        expect(await service.consultSession("A", phoneB!)).toBe(false);
        expect(await service.openSession("A", issued.secret)).toBeNull();

        const again = await service.issue({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            rotate: true,
            expectedVersion: issued.version,
        });
        expect(again.secret).not.toBe(issued.secret);
        expect((await service.get("A", "supplier-a")).publicCode).toBe(publicCode);
        expect(await service.openSession("A", issued.secret)).toBeNull();
        expect(await service.openSession("A", again.secret)).toBeTruthy();
        await expect(service.issue({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            rotate: true,
            expectedVersion: issued.version,
        })).rejects.toMatchObject({ errorCode: "STALE_VERSION" });
        expect(repo.rows[0].secretHash?.equals(partnerTokenDigest(again.secret))).toBe(true);
        expect(repo.rows.filter((row) => row.secretHash?.equals(partnerTokenDigest(issued.secret)))).toHaveLength(0);
    });

    it("desativar interrompe sessão nova e conserva o saldo e o código", async () => {
        const { repo, service } = world();
        const saved = await service.save({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            enabled: true,
            rateBps: 500,
            expectedVersion: 0,
        });
        const issued = await service.issue({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            rotate: false,
            expectedVersion: saved.version,
        });
        const code = (await service.get("A", "supplier-a")).publicCode;
        repo.balances.set(repo.rows[0].id, 2);
        const disabled = await service.save({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            enabled: false,
            rateBps: 500,
            expectedVersion: issued.version,
        });
        expect(disabled.enabled).toBe(false);
        expect(await repo.countBalances(repo.rows[0].id)).toBe(2);
        expect((await service.get("A", "supplier-a")).publicCode).toBe(code);
        expect(await service.openSession("A", issued.secret)).toBeNull();
        await expect(service.issue({
            venueId: "A",
            contactId: "supplier-a",
            actorId: "gestor",
            rotate: true,
            expectedVersion: disabled.version,
        })).rejects.toMatchObject({ errorCode: "INACTIVE" });
    });

    it("histórico bloqueia exclusão e troca de tipo", async () => {
        const deleted: string[] = [];
        const updated: string[] = [];
        const prisma = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
            $queryRaw: async () => [{ type: "SUPPLIER", linkedUserId: null }],
            contact: {
                delete: async ({ where }: { where: { id: string } }) => {
                    deleted.push(where.id);
                    return { id: where.id };
                },
                update: async ({ where }: { where: { id: string } }) => {
                    updated.push(where.id);
                    return { id: where.id };
                },
            },
            partnership: {
                findUnique: async () => ({ id: "part-1" }),
            },
        };
        const repository = new PrismaContactRepository(prisma as never);
        await expect(repository.delete("supplier-a")).rejects.toMatchObject({ code: "HISTORY" });
        await expect(repository.update({
            contactId: "supplier-a",
            data: { type: "TEAM_MEMBER" },
        })).rejects.toMatchObject({ code: "HISTORY" });
        expect(deleted).toEqual([]);
        expect(updated).toEqual([]);

        const useCase = new DeleteContactUseCase({
            getById: async () => ({ id: "supplier-a", name: "Fornecedor" }),
            delete: async () => {
                throw new PartnerLinkError("HISTORY");
            },
        } as never);
        await expect(useCase.execute({ contactId: "supplier-a" })).rejects.toMatchObject({ statusCode: 409 });
    });
});
