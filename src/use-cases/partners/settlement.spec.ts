import { AsyncLocalStorage } from "async_hooks";
import { readFileSync } from "fs";
import { resolve } from "path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it } from "vitest";
import { partnerAccess } from "../../middleware/partnerAccess";
import {
    readPartnerLedger,
    recordPartnerCorrection,
    recordPartnerPayment,
    SettlementError,
} from "./settlement";

const NOW = new Date("2026-12-09T15:00:00.000Z");
const DAY = "2026-12-09";

type CommissionRow = {
    id: string;
    venueId: string;
    referralId: string;
    dueCents: bigint;
    status: string;
    version: number;
    activeKey: string | null;
    closedAt: Date;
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

class LedgerMemory {
    partnerships: Array<{ id: string; venueId: string; contactId: string | null }> = [{ id: "p1", venueId: "v1", contactId: "contact-1" }];
    referrals = [{ id: "r1", venueId: "v1", partnershipId: "p1" }];
    commissions: CommissionRow[] = [{
        id: "c1",
        venueId: "v1",
        referralId: "r1",
        dueCents: 150000n,
        status: "DUE",
        version: 0,
        activeKey: "r1",
        closedAt: new Date("2026-12-01T15:00:00.000Z"),
    }];
    movements: MovementRow[] = [];
    audits: { commissionId: string; requestId: string; action: string; after: unknown }[] = [];
    private seq = 0;
    private scopes = new AsyncLocalStorage<Array<() => void>>();

    client(): PrismaClient {
        return this as unknown as PrismaClient;
    }

    async $transaction<T>(fn: (db: LedgerMemory) => Promise<T>): Promise<T> {
        const local: Array<() => void> = [];
        try {
            return await this.scopes.run(local, () => fn(this));
        } catch (error) {
            while (local.length) local.pop()?.();
            throw error;
        }
    }

    private undo(restore: () => void) {
        this.scopes.getStore()?.push(restore);
    }

    $queryRaw = async () => [];

    partnership = {
        findFirst: async (args: { where: { venueId: string; contactId?: string; id?: string } }) => {
            return this.partnerships.find((row) => row.venueId === args.where.venueId
                && (args.where.id ? row.id === args.where.id : row.contactId === args.where.contactId)) ?? null;
        },
    };

    referral = {
        findMany: async (args: { where: { venueId: string; partnershipId: string } }) => {
            return this.referrals.filter((row) => row.venueId === args.where.venueId && row.partnershipId === args.where.partnershipId);
        },
    };

    partnerCommission = {
        findMany: async (args: { where: { venueId: string; referralId: { in: string[] } } }) => {
            return this.commissions
                .filter((row) => row.venueId === args.where.venueId && args.where.referralId.in.includes(row.referralId))
                .map((row) => ({
                    ...row,
                    movements: this.movements.filter((line) => line.commissionId === row.id),
                }));
        },
        updateMany: async (args: {
            where: { id: string; venueId: string; version: number; status: string };
            data: { status: string; version: { increment: number } };
        }) => {
            const row = this.commissions.find((item) => (
                item.id === args.where.id
                && item.venueId === args.where.venueId
                && item.version === args.where.version
                && item.status === args.where.status
            ));
            if (!row) return { count: 0 };
            const previous = { status: row.status, version: row.version };
            row.status = args.data.status;
            row.version += args.data.version.increment;
            this.undo(() => Object.assign(row, previous));
            return { count: 1 };
        },
    };

    partnerMovement = {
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
            if (data.reversesId && this.movements.some((row) => row.reversesId === data.reversesId)) {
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
        create: async (args: { data: { commissionId: string; requestId: string; action: string; after: unknown } }) => {
            const row = args.data;
            this.audits.push(row);
            this.undo(() => {
                this.audits = this.audits.filter((item) => item !== row);
            });
            return row;
        },
        findFirst: async (args: { where: { requestId: string; commissionId: string } }) => {
            return this.audits.find((row) => row.requestId === args.where.requestId && row.commissionId === args.where.commissionId) ?? null;
        },
    };
}

function pay(memory: LedgerMemory, key: string, patch: Record<string, unknown> = {}) {
    return recordPartnerPayment(memory.client(), {
        venueId: "v1",
        contactId: "contact-1",
        commissionId: "c1",
        actorId: "user-1",
        idempotencyKey: key,
        expectedVersion: 0,
        amount: "150000",
        effectiveDate: DAY,
        method: "PIX",
        note: "Repasse integral",
        now: NOW,
        ...patch,
    });
}

describe("baixa manual e conciliação", () => {
    it("consulta e baixa por vendedor independente sem permitir replay pela ficha errada", async () => {
        const memory = new LedgerMemory();
        memory.partnerships[0].contactId = null;
        memory.partnerships.push({ id: "p2", venueId: "v1", contactId: null });
        const args = {
            venueId: "v1", sellerId: "p1", commissionId: "c1", actorId: "operador",
            idempotencyKey: "vendedor-independente", expectedVersion: 0, amount: "150000",
            effectiveDate: DAY, now: NOW,
        };
        const initial = await readPartnerLedger(memory.client(), { venueId: "v1", sellerId: "p1", now: NOW });
        expect(initial.items).toHaveLength(1);
        await expect(readPartnerLedger(memory.client(), { venueId: "v2", sellerId: "p1", now: NOW })).rejects.toBeInstanceOf(SettlementError);
        const paid = await recordPartnerPayment(memory.client(), args);
        expect(await recordPartnerPayment(memory.client(), args)).toEqual(paid);
        await expect(recordPartnerPayment(memory.client(), { ...args, sellerId: "p2" })).rejects.toBeInstanceOf(SettlementError);
        expect(memory.movements).toHaveLength(1);
    });

    const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
    const previousWrites = process.env.PARTNER_WRITES_ENABLED;

    afterEach(() => {
        if (previousAccess === undefined) delete process.env.PARTNER_ACCESS_ENABLED;
        else process.env.PARTNER_ACCESS_ENABLED = previousAccess;
        if (previousWrites === undefined) delete process.env.PARTNER_WRITES_ENABLED;
        else process.env.PARTNER_WRITES_ENABLED = previousWrites;
    });

    it("C21: duas baixas simultâneas deixam um lançamento e o retry devolve o mesmo resultado", async () => {
        const memory = new LedgerMemory();
        const raced = await Promise.allSettled([pay(memory, "op-a"), pay(memory, "op-b")]);
        const fulfilled = raced.filter((item) => item.status === "fulfilled");
        const rejected = raced.filter((item) => item.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(memory.movements).toHaveLength(1);
        const paid = fulfilled[0].status === "fulfilled" ? fulfilled[0].value : null;
        expect(paid).toMatchObject({ movementId: memory.movements[0].id, status: "PAID", version: 1 });
        const winnerKey = memory.movements[0].id === paid?.movementId
            ? (raced[0].status === "fulfilled" ? "op-a" : "op-b")
            : "op-a";
        const replay = await pay(memory, winnerKey);
        expect(replay).toEqual(paid);
        expect(memory.movements).toHaveLength(1);
        const ledger = await readPartnerLedger(memory.client(), { venueId: "v1", contactId: "contact-1", now: NOW });
        expect(ledger.summary.paid).toBe("150000");
        expect(ledger.summary.pending).toBe("0");
        expect(ledger.items[0]).toMatchObject({ commissionId: "c1", status: "PAID", amount: "150000", version: 1 });
        expect(JSON.stringify(ledger)).not.toMatch(/email|whatsapp|cpf|cnpj|keyHash|requestHash/);
    });

    it("C22: a correção exige motivo e autorização, preserva a baixa e a segunda chave é negada", async () => {
        const memory = new LedgerMemory();
        const paid = await pay(memory, "op-a");
        await expect(recordPartnerCorrection(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            movementId: paid.movementId,
            actorId: "user-2",
            idempotencyKey: "rev-1",
            expectedVersion: paid.version,
            reason: "   ",
            effectiveDate: DAY,
            authorized: true,
            now: NOW,
        })).rejects.toMatchObject({ errorCode: "REASON_REQUIRED", status: 422 });
        await expect(recordPartnerCorrection(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            movementId: paid.movementId,
            actorId: "user-2",
            idempotencyKey: "rev-1",
            expectedVersion: paid.version,
            reason: "Registro duplicado no controle externo",
            effectiveDate: DAY,
            authorized: false,
            now: NOW,
        })).rejects.toMatchObject({ errorCode: "CORRECTION_FORBIDDEN", status: 403 });
        expect(memory.movements).toHaveLength(1);

        const corrected = await recordPartnerCorrection(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            movementId: paid.movementId,
            actorId: "user-2",
            idempotencyKey: "rev-1",
            expectedVersion: paid.version,
            reason: "Registro duplicado no controle externo",
            effectiveDate: DAY,
            authorized: true,
            now: NOW,
        });
        expect(corrected).toMatchObject({ reversesId: paid.movementId, status: "DUE", version: 2 });
        const replay = await recordPartnerCorrection(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            movementId: paid.movementId,
            actorId: "user-2",
            idempotencyKey: "rev-1",
            expectedVersion: paid.version,
            reason: "Registro duplicado no controle externo",
            effectiveDate: DAY,
            authorized: true,
            now: NOW,
        });
        expect(replay).toEqual(corrected);
        await expect(recordPartnerCorrection(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            movementId: paid.movementId,
            actorId: "user-2",
            idempotencyKey: "rev-2",
            expectedVersion: corrected.version,
            reason: "Outro motivo",
            effectiveDate: DAY,
            authorized: true,
            now: NOW,
        })).rejects.toMatchObject({ errorCode: "ALREADY_REVERSED", status: 409 });
        expect(memory.movements.map((row) => row.id)).toContain(paid.movementId);
        expect(memory.movements.filter((row) => row.kind === "REVERSE")).toHaveLength(1);
        const ledger = await readPartnerLedger(memory.client(), { venueId: "v1", contactId: "contact-1", now: NOW });
        expect(ledger.summary.pending).toBe("150000");
        expect(ledger.summary.paid).toBe("0");
        expect(ledger.items[0].movements.map((line) => line.effectiveDate)).toEqual([DAY, DAY]);
        expect(ledger.items[0].movements[1].reason).toBe("Registro duplicado no controle externo");
    });

    it("C23: valor diferente, versão velha ou data futura não gravam", async () => {
        const memory = new LedgerMemory();
        await expect(pay(memory, "parcial", { amount: "149999" })).rejects.toMatchObject({ errorCode: "AMOUNT_MISMATCH", status: 422 });
        await expect(pay(memory, "velha", { expectedVersion: 4 })).rejects.toMatchObject({ errorCode: "STALE_VERSION", status: 409 });
        await expect(pay(memory, "futura", { effectiveDate: "2026-12-10" })).rejects.toMatchObject({ errorCode: "FUTURE_DATE", status: 422 });
        expect(memory.movements).toHaveLength(0);
        expect(memory.commissions[0]).toMatchObject({ status: "DUE", version: 0 });
    });

    it("A9: totais globais, filtro, cursor inválido e escopo da casa", async () => {
        const memory = new LedgerMemory();
        memory.commissions.push({
            id: "c2",
            venueId: "v1",
            referralId: "r1",
            dueCents: 50000n,
            status: "PAID",
            version: 3,
            activeKey: null,
            closedAt: new Date("2026-11-01T15:00:00.000Z"),
        });
        const ledger = await readPartnerLedger(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            status: "DUE",
            from: "2026-12-01",
            to: "2026-12-31",
            now: NOW,
        });
        expect(ledger.items.map((item) => item.commissionId)).toEqual(["c1"]);
        expect(ledger.summary.generated).toBe("200000");
        expect(ledger.summary.pending).toBe("150000");
        await expect(readPartnerLedger(memory.client(), {
            venueId: "v1",
            contactId: "contact-1",
            cursor: "nao-e-cursor",
            now: NOW,
        })).rejects.toMatchObject({ errorCode: "INVALID_CURSOR", status: 400 });
        await expect(readPartnerLedger(memory.client(), {
            venueId: "v2",
            contactId: "contact-1",
            now: NOW,
        })).rejects.toMatchObject({ errorCode: "PARTNER_NOT_FOUND", status: 404 });
        await expect(pay(memory, "alheia", { contactId: "contact-2" })).rejects.toBeInstanceOf(SettlementError);
        expect(memory.movements).toHaveLength(0);
    });

    it("revisão bloqueia a baixa e a mesma chave com outro corpo conflita", async () => {
        const memory = new LedgerMemory();
        memory.commissions[0].status = "REVIEW";
        await expect(pay(memory, "revisao")).rejects.toMatchObject({ errorCode: "IN_REVIEW", status: 409 });
        memory.commissions[0].status = "DUE";
        await pay(memory, "mesma");
        await expect(pay(memory, "mesma", { note: "outro texto" })).rejects.toMatchObject({ errorCode: "IDEMPOTENCY_CONFLICT", status: 409 });
        expect(memory.movements).toHaveLength(1);
    });

    it("o extrato continua legível com a escrita congelada e o repasse não entra em expense nem payment", async () => {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        delete process.env.PARTNER_WRITES_ENABLED;
        const db = {
            venue: { findUnique: async () => ({ organizationId: "org-1" }) },
            userVenuePermission: { findFirst: async () => ({ permissions: "PAY_PARTNER_COMMISSION" }) },
        };
        const allowed = { statusCode: 0, body: undefined as unknown, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
        const next = { called: false, fn() { this.called = true; } };
        await partnerAccess("ledger", db as never)(
            { params: { venueId: "v1" }, user: { id: "user-1" } } as never,
            allowed as never,
            next.fn.bind(next),
        );
        expect(next.called).toBe(true);
        const denied = { statusCode: 0, body: undefined as unknown, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
        const blocked = { called: false, fn() { this.called = true; } };
        await partnerAccess("pay", db as never)(
            { params: { venueId: "v1" }, user: { id: "user-1" } } as never,
            denied as never,
            blocked.fn.bind(blocked),
        );
        expect(denied.statusCode).toBe(403);
        expect(blocked.called).toBe(false);

        const root = resolve(__dirname, "../..");
        const settlement = readFileSync(resolve(__dirname, "settlement.ts"), "utf8");
        const expenseRepo = readFileSync(resolve(root, "repositories/in-prisma/expense-in-prisma-repository.ts"), "utf8");
        const paymentRouter = readFileSync(resolve(root, "router/payment.ts"), "utf8");
        const expenseRouter = readFileSync(resolve(root, "router/expense.ts"), "utf8");
        expect(settlement).not.toMatch(/expense-in-prisma-repository|router\/payment|router\/expense|partnerMovement\.delete|partnerCommission\.delete/);
        expect(expenseRepo).not.toMatch(/partnerMovement|partnerCommission/);
        expect(paymentRouter).not.toMatch(/settlement|partnerMovement/);
        expect(expenseRouter).not.toMatch(/settlement|partnerMovement/);
    });
});
