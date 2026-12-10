import { AsyncLocalStorage } from "async_hooks";
import { readFileSync } from "fs";
import { resolve } from "path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it } from "vitest";
import { calcProposalAmounts } from "../../functions/proposal-amounts";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import {
    openPortalSession,
    previewPortal,
    readPortal,
    type PortalIdentity,
    type PortalOrder,
    type PortalStore,
} from "./portal";
import { reconcileAgendaObligation } from "./reconcile";
import {
    readPartnerLedger,
    recordPartnerPayment,
    SettlementError,
} from "./settlement";

const NOW = new Date("2026-12-09T15:00:00.000Z");
const DAY = "2026-12-09";
const FORBIDDEN = /email|whatsapp|cpf|cnpj|keyHash|requestHash|secret|telefone|documento|referralId/i;

type CommissionRow = {
    id: string;
    venueId: string;
    referralId: string;
    cycle: number;
    basisCents: bigint;
    rateBps: number;
    dueCents: bigint;
    status: string;
    version: number;
    activeKey: string | null;
    closedAt: Date;
    endedAt: Date | null;
};

type MovementRow = {
    id: string;
    venueId: string;
    commissionId: string;
    kind: "PAY" | "REVERSE";
    amountCents: bigint;
    effectiveDate: string;
    actorId: string;
    note: string | null;
    method: string | null;
    reversesId: string | null;
    keyHash: Buffer;
    requestHash: Buffer;
    createdAt: Date;
};

type AuditRow = {
    action: string;
    commissionId: string | null;
    requestId: string | null;
    after: unknown;
};

class HomologMemory {
    proposals = [{
        id: "p1",
        venueId: "v1",
        type: "EVENT",
        basePrice: 15000,
        extraHourPrice: 0,
        extraHoursQty: 0,
        discountPercent: 0,
    }];
    referrals = [{ id: "ref-p1", venueId: "v1", partnershipId: "part-1", proposalId: "p1", rateBps: 1000 }];
    partnerships = [{ id: "part-1", venueId: "v1", contactId: "contact-1" }];
    events: { id: string; venueId: string; proposalId: string; type: string }[] = [];
    commissions: CommissionRow[] = [];
    movements: MovementRow[] = [];
    audits: AuditRow[] = [];
    locks: string[] = [];
    failBeforeCommit = false;
    private seq = 0;
    private scopes = new AsyncLocalStorage<Array<() => void>>();
    private chain: Promise<void> = Promise.resolve();

    client(): PrismaClient {
        return this as unknown as PrismaClient;
    }

    async $transaction<T>(fn: (db: HomologMemory) => Promise<T>): Promise<T> {
        if (this.scopes.getStore()) return this.execute(fn);
        const previous = this.chain;
        let release = () => undefined as void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.chain = gate;
        await previous;
        try {
            return await this.execute(fn);
        } finally {
            release();
        }
    }

    private async execute<T>(fn: (db: HomologMemory) => Promise<T>): Promise<T> {
        const local: Array<() => void> = [];
        try {
            const result = await this.scopes.run(local, () => fn(this));
            if (this.failBeforeCommit) {
                this.failBeforeCommit = false;
                throw new Error("falha antes do commit");
            }
            return result;
        } catch (error) {
            while (local.length) local.pop()?.();
            throw error;
        }
    }

    private undo(restore: () => void) {
        this.scopes.getStore()?.push(restore);
    }

    openReservation() {
        const row = { id: "e1", venueId: "v1", proposalId: "p1", type: "EVENT" };
        this.events.push(row);
        this.undo(() => {
            this.events = this.events.filter((item) => item.id !== row.id);
        });
    }

    dropReservation() {
        const previous = this.events;
        this.events = [];
        this.undo(() => {
            this.events = previous;
        });
    }

    $queryRaw = async (strings: TemplateStringsArray) => {
        this.locks.push(Array.from(strings).join("?"));
        return [];
    };

    proposal = {
        findFirst: async (args: { where: { id: string; venueId: string } }) => {
            return this.proposals.find((row) => row.id === args.where.id && row.venueId === args.where.venueId) ?? null;
        },
    };

    referral = {
        findUnique: async (args: { where: { proposalId: string } }) => {
            return this.referrals.find((row) => row.proposalId === args.where.proposalId) ?? null;
        },
        findMany: async (args: { where: { venueId: string; partnershipId: string } }) => {
            return this.referrals.filter((row) => row.venueId === args.where.venueId && row.partnershipId === args.where.partnershipId);
        },
    };

    partnership = {
        findFirst: async (args: { where: { venueId: string; contactId: string } }) => {
            return this.partnerships.find((row) => row.venueId === args.where.venueId && row.contactId === args.where.contactId) ?? null;
        },
    };

    dateEvent = {
        findFirst: async (args: { where: { venueId: string; proposalId: string; type: { in: string[] } } }) => {
            return this.events.find((row) => (
                row.venueId === args.where.venueId
                && row.proposalId === args.where.proposalId
                && args.where.type.in.includes(row.type)
            )) ?? null;
        },
    };

    partnerCommission = {
        findFirst: async (args: { where: { referralId: string; activeKey?: { not: null } }; orderBy?: { cycle: "desc" } }) => {
            const rows = this.commissions.filter((row) => {
                if (row.referralId !== args.where.referralId) return false;
                if (args.where.activeKey?.not === null && row.activeKey === null) return false;
                return true;
            });
            if (args.orderBy?.cycle === "desc") rows.sort((left, right) => right.cycle - left.cycle);
            return rows[0] ?? null;
        },
        findMany: async (args: { where: { venueId: string; referralId: { in: string[] } } }) => {
            return this.commissions
                .filter((row) => row.venueId === args.where.venueId && args.where.referralId.in.includes(row.referralId))
                .map((row) => ({
                    ...row,
                    movements: this.movements.filter((line) => line.commissionId === row.id),
                }));
        },
        create: async (args: { data: Omit<CommissionRow, "id" | "version" | "endedAt">; select?: { id: boolean; cycle: boolean; status: boolean } }) => {
            if (args.data.activeKey && this.commissions.some((row) => row.activeKey === args.data.activeKey)) {
                throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "5.22.0" });
            }
            const row: CommissionRow = { id: `c${++this.seq}`, version: 0, endedAt: null, ...args.data };
            this.commissions.push(row);
            this.undo(() => {
                this.commissions = this.commissions.filter((item) => item.id !== row.id);
            });
            return args.select ? { id: row.id, cycle: row.cycle, status: row.status } : row;
        },
        updateMany: async (args: {
            where: { id: string; venueId?: string; version: number; status?: string | { in: string[] }; activeKey?: string | null };
            data: { status: string; version: { increment: number }; endedAt?: Date; activeKey?: string | null };
        }) => {
            const row = this.commissions.find((item) => matches(item, args.where));
            if (!row) return { count: 0 };
            const previous = { status: row.status, version: row.version, activeKey: row.activeKey, endedAt: row.endedAt };
            row.status = args.data.status;
            row.version += args.data.version.increment;
            if ("activeKey" in args.data) row.activeKey = args.data.activeKey ?? null;
            if (args.data.endedAt) row.endedAt = args.data.endedAt;
            this.undo(() => Object.assign(row, previous));
            return { count: 1 };
        },
    };

    partnerMovement = {
        findMany: async (args: { where: { commissionId: string } }) => {
            return this.movements.filter((row) => row.commissionId === args.where.commissionId);
        },
        findFirst: async (args: { where: { venueId?: string; keyHash?: Buffer; id?: string; kind?: string; reversesId?: string } }) => {
            const where = args.where;
            return this.movements.find((row) => {
                if (where.venueId && row.venueId !== where.venueId) return false;
                if (where.id && row.id !== where.id) return false;
                if (where.kind && row.kind !== where.kind) return false;
                if (where.reversesId && row.reversesId !== where.reversesId) return false;
                if (where.keyHash && !row.keyHash.equals(where.keyHash)) return false;
                return true;
            }) ?? null;
        },
        create: async (args: { data: Omit<MovementRow, "id" | "createdAt" | "note" | "method" | "reversesId"> & { note?: string | null; method?: string | null; reversesId?: string | null }; select?: { id: boolean } }) => {
            const data = args.data;
            if (this.movements.some((row) => row.venueId === data.venueId && row.keyHash.equals(data.keyHash))) {
                throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "5.22.0" });
            }
            const row: MovementRow = {
                id: `m${++this.seq}`,
                createdAt: new Date(NOW.getTime() + this.seq),
                note: data.note ?? null,
                method: data.method ?? null,
                reversesId: data.reversesId ?? null,
                ...data,
            };
            this.movements.push(row);
            this.undo(() => {
                this.movements = this.movements.filter((item) => item.id !== row.id);
            });
            return args.select ? { id: row.id } : row;
        },
    };

    partnerAudit = {
        findFirst: async (args: { where: { venueId: string; commissionId: string; requestId: string } }) => {
            return this.audits.find((row) => row.commissionId === args.where.commissionId && row.requestId === args.where.requestId) ?? null;
        },
        create: async (args: { data: AuditRow }) => {
            this.audits.push(args.data);
            this.undo(() => {
                this.audits = this.audits.filter((item) => item !== args.data);
            });
            return args.data;
        },
    };
}

function matches(row: CommissionRow, where: { id: string; venueId?: string; version: number; status?: string | { in: string[] }; activeKey?: string | null }): boolean {
    if (row.id !== where.id || row.version !== where.version) return false;
    if (where.venueId && row.venueId !== where.venueId) return false;
    if (typeof where.status === "string" && row.status !== where.status) return false;
    if (where.status && typeof where.status === "object" && !where.status.in.includes(row.status)) return false;
    if ("activeKey" in where && row.activeKey !== where.activeKey) return false;
    return true;
}

const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
const previousWrites = process.env.PARTNER_WRITES_ENABLED;

function enablePartners() {
    process.env.PARTNER_ACCESS_ENABLED = "true";
    process.env.PARTNER_WRITES_ENABLED = "true";
}

function restore(name: "PARTNER_ACCESS_ENABLED" | "PARTNER_WRITES_ENABLED", value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

async function closeCycle(memory: HomologMemory) {
    return memory.$transaction(async () => {
        memory.openReservation();
        return reconcileAgendaObligation(memory.client(), { venueId: "v1", proposalId: "p1" });
    });
}

async function payCycle(memory: HomologMemory, key: string) {
    return memory.$transaction(async () => {
        const active = memory.commissions.find((row) => row.activeKey);
        if (!active) throw new SettlementError("NOT_FOUND", "COMMISSION_NOT_FOUND", "Nao encontrado", "Obrigação não encontrada.");
        return recordPartnerPayment(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            commissionId: active.id,
            actorId: "user-1",
            idempotencyKey: key,
            expectedVersion: active.version,
            amount: active.dueCents.toString(),
            effectiveDate: DAY,
            method: "PIX",
            note: "Repasse integral",
            now: NOW,
        });
    });
}

async function reopenCycle(memory: HomologMemory) {
    return memory.$transaction(async () => {
        memory.dropReservation();
        return reconcileAgendaObligation(memory.client(), { venueId: "v1", proposalId: "p1" });
    });
}

function identity(): PortalIdentity {
    return {
        partnershipId: "part-1",
        venueId: "v1",
        venueName: "Casa",
        hosts: ["casa.example"],
        contactId: "contact-1",
        enabled: true,
        revoked: false,
        accessVersion: 1,
        secretExpiresAt: "2027-01-01T00:00:00.000Z",
        hasSecret: true,
        rateBps: 1000,
        publicCode: "codigo",
        profileName: "Marina",
        profileRole: null,
        profileCategory: null,
    };
}

function order(): PortalOrder {
    return {
        referralId: "ref-p1",
        event: "WEDDING",
        date: "2027-09-18",
        closed: true,
        rateBps: 1000,
        basisCents: 1500000n,
        dueCents: 150000n,
        status: "DUE",
        generatedCents: 150000n,
        voidCents: 0n,
        paidCents: 0n,
        pendingCents: 150000n,
        reviewCents: 0n,
    };
}

function portalStore(): PortalStore {
    const row = identity();
    const sessions: Array<{ digest: Buffer; version: number; expiresAt: string }> = [];
    return {
        findBySecret: async () => row,
        findByContact: async () => null,
        findBySession: async (digest) => {
            const found = sessions.find((item) => item.digest.equals(digest));
            if (!found) return null;
            return { identity: row, version: found.version, expiresAt: found.expiresAt, revokedAt: null };
        },
        insertSession: async (input) => {
            sessions.push(input);
        },
        listOrders: async () => [order()],
        preview: async (_userId, venueId) => (venueId === "v1" ? { identity: row, allowed: true } : null),
    };
}

describe("homologação integrada da parceria", () => {
    afterEach(() => {
        restore("PARTNER_ACCESS_ENABLED", previousAccess);
        restore("PARTNER_WRITES_ENABLED", previousWrites);
    });

    it("C31: fechamento, baixa e reabertura serializam sem saldo duplicado", async () => {
        enablePartners();
        const memory = new HomologMemory();
        const raced = await Promise.allSettled([
            closeCycle(memory),
            payCycle(memory, "op-a"),
            reopenCycle(memory),
        ]);
        expect(raced.map((item) => item.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
        expect(memory.commissions).toHaveLength(1);
        expect(memory.commissions[0]).toMatchObject({ status: "REVIEW", dueCents: 150000n, version: 2 });
        expect(memory.movements).toHaveLength(1);
        expect(memory.movements[0]).toMatchObject({ kind: "PAY", amountCents: 150000n });
        expect(memory.audits.map((row) => row.action)).toEqual(["commission.opened", "commission.paid", "commission.review"]);
        expect(memory.locks.some((sql) => sql.includes("FOR UPDATE"))).toBe(true);
        const ledger = await readPartnerLedger(memory.client(), { venueId: "v1", contactId: "contact-1", now: NOW });
        expect(ledger.summary.paid).toBe("150000");
        expect(ledger.summary.generated).toBe("150000");
        expect(ledger.items).toHaveLength(1);
        expect(JSON.stringify(ledger)).not.toMatch(FORBIDDEN);
        expect(JSON.stringify(memory.audits)).not.toMatch(FORBIDDEN);
    });

    it("C31: duas baixas no mesmo ciclo deixam um lançamento", async () => {
        enablePartners();
        const memory = new HomologMemory();
        await closeCycle(memory);
        const raced = await Promise.allSettled([
            payCycle(memory, "op-a"),
            payCycle(memory, "op-b"),
        ]);
        expect(raced.filter((item) => item.status === "fulfilled")).toHaveLength(1);
        expect(raced.filter((item) => item.status === "rejected")).toHaveLength(1);
        const rejected = raced.find((item) => item.status === "rejected") as PromiseRejectedResult;
        expect(rejected.reason).toMatchObject({ status: 409, errorCode: "ALREADY_PAID" });
        expect(memory.movements).toHaveLength(1);
        const ledger = await readPartnerLedger(memory.client(), { venueId: "v1", contactId: "contact-1", now: NOW });
        expect(ledger.summary.paid).toBe("150000");
    });

    it("C31: falha antes do commit desfaz fechamento e baixa", async () => {
        enablePartners();
        const memory = new HomologMemory();
        memory.failBeforeCommit = true;
        await expect(closeCycle(memory)).rejects.toThrow("falha antes do commit");
        expect(memory.commissions).toHaveLength(0);
        expect(memory.events).toHaveLength(0);
        expect(memory.audits).toHaveLength(0);

        await closeCycle(memory);
        memory.failBeforeCommit = true;
        await expect(payCycle(memory, "op-falha")).rejects.toThrow("falha antes do commit");
        expect(memory.commissions[0]).toMatchObject({ status: "DUE", version: 0 });
        expect(memory.movements).toHaveLength(0);
        expect(memory.audits.map((row) => row.action)).toEqual(["commission.opened"]);
    });

    it("matriz de status, campos ausentes e contrato antigo", async () => {
        enablePartners();
        const memory = new HomologMemory();
        await closeCycle(memory);
        await expect(readPartnerLedger(memory.client(), {
            venueId: "v2",
            contactId: "contact-1",
            now: NOW,
        })).rejects.toMatchObject({ status: 404, errorCode: "PARTNER_NOT_FOUND" });
        const partial = memory.commissions[0];
        await expect(recordPartnerPayment(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            commissionId: partial.id,
            actorId: "user-1",
            idempotencyKey: "parcial",
            expectedVersion: 0,
            amount: "1",
            effectiveDate: DAY,
            now: NOW,
        })).rejects.toMatchObject({ status: 422, errorCode: "AMOUNT_MISMATCH" });
        await expect(recordPartnerPayment(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            commissionId: partial.id,
            actorId: "user-1",
            idempotencyKey: "velha",
            expectedVersion: 9,
            amount: "150000",
            effectiveDate: DAY,
            now: NOW,
        })).rejects.toMatchObject({ status: 409, errorCode: "STALE_VERSION" });
        expect(memory.movements).toHaveLength(0);

        const store = portalStore();
        await expect(openPortalSession(store, {
            secret: "segredo",
            venueKey: "Casa",
            host: "casa.example",
            origin: "https://outro.example",
            ip: "203.0.113.8",
        }, undefined, NOW)).rejects.toMatchObject({ status: 401 });
        await expect(previewPortal(store, { userId: "", venueId: "v1", contactId: "contact-1" })).rejects.toMatchObject({ status: 403 });
        await expect(previewPortal(store, { userId: "user-1", venueId: "v2", contactId: "contact-1" })).rejects.toMatchObject({ status: 404 });
        const opened = await openPortalSession(store, {
            secret: "segredo",
            venueKey: "Casa",
            host: "casa.example",
            origin: "https://casa.example",
            ip: "203.0.113.9",
        }, undefined, NOW);
        await expect(readPortal(store, { session: opened.session, partnerId: "outro" }, NOW)).rejects.toMatchObject({ status: 401 });
        const projection = await readPortal(store, { session: opened.session, origin: "https://casa.example" }, NOW);
        expect(projection.summary.pending).toBe("150000");
        expect(projection.items).toHaveLength(1);
        expect(JSON.stringify(projection)).not.toMatch(FORBIDDEN);

        const legacy = calcProposalAmounts({
            venue: {
                id: "venue-1",
                pricingModel: "PER_PERSON",
                pricePerPerson: 100,
                standardEventDuration: 4,
                minimumPrice: null,
                minimumPricePeriods: [],
                seasonalFee: [],
            },
            unitPrice: 100,
            hasMonthlyRevenue: false,
            startDate: new Date("2026-11-20T14:00:00.000Z"),
            endDate: new Date("2026-11-20T18:00:00.000Z"),
            guestNumber: 20,
            services: 0,
        });
        expect(legacy).toMatchObject({ totalAmount: 2000, minimumApplied: false });
        expect(legacy).not.toHaveProperty("rateBps");
        expect(legacy).not.toHaveProperty("dueCents");

        const partnersRouter = readFileSync(resolve(__dirname, "../../router/partners.ts"), "utf8");
        const portalRouter = readFileSync(resolve(__dirname, "../../router/partner-portal.ts"), "utf8");
        expect(partnersRouter).toMatch(/res\.status\(error\.status\)/);
        expect(portalRouter).toMatch(/res\.status\(error\.status\)/);
        expect(new HttpConflictError("Obrigação").statusCode).toBe(409);
    });
});
