import { AsyncLocalStorage } from "async_hooks";
import { readFileSync } from "fs";
import { resolve } from "path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { PrismaDateEventRepository } from "../../repositories/in-prisma/date-event-in-prisma-repository";
import { assertCommissionPayable } from "./protect";

type EventRow = {
    id: string;
    venueId: string;
    proposalId: string | null;
    type: string;
    title: string;
    startDate: Date;
    endDate: Date;
};

type ProposalRow = {
    id: string;
    venueId: string;
    approved: boolean;
    type: string;
    basePrice: number;
    extraHourPrice: number;
    extraHoursQty: number;
    discountPercent: number;
    startDate: Date;
    endDate: Date;
    rentalCategoryId: string | null;
    optionSet: { publishedRevision: number; selectedOptionId: string | null } | null;
};

type CommissionRow = {
    id: string;
    venueId: string;
    referralId: string;
    cycle: number;
    basisCents: bigint;
    rateBps: number;
    rateOrigin?: string;
    rentalCategoryId?: string;
    incentiveVersionId?: string;
    dueCents: bigint;
    status: string;
    version: number;
    closedAt: Date;
    endedAt: Date | null;
    activeKey: string | null;
};

class AgendaMemory {
    events: EventRow[] = [];
    proposals: ProposalRow[] = [];
    referrals: { id: string; venueId: string; partnershipId: string; proposalId: string; rateBps: number; sellerIncentives?: boolean }[] = [];
    commissions: CommissionRow[] = [];
    movements: { commissionId: string; kind: "PAY" | "REVERSE"; amountCents: bigint }[] = [];
    audits: { action: string; commissionId: string | null }[] = [];
    raceActiveReads = false;
    failNextAudit = false;
    private seq = 0;
    private scopes = new AsyncLocalStorage<Array<() => void>>();
    private activeWaiters: Array<() => void> = [];

    client(): PrismaClient {
        return this as unknown as PrismaClient;
    }

    async $transaction<T>(fn: (db: AgendaMemory) => Promise<T>): Promise<T> {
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

    dateEvent = {
        findFirst: async (args: { where: Record<string, unknown> }) => this.findEvent(args.where),
        findUniqueOrThrow: async (args: { where: { id: string } }) => {
            const row = this.events.find((event) => event.id === args.where.id);
            if (!row) throw new Error("ausente");
            return row;
        },
        create: async (args: { data: Omit<EventRow, "id"> & { proposalId?: string } }) => {
            const row: EventRow = { ...args.data, id: `e${++this.seq}`, proposalId: args.data.proposalId ?? null };
            this.events.push(row);
            this.undo(() => {
                this.events = this.events.filter((event) => event.id !== row.id);
            });
            return row;
        },
        update: async (args: { where: { id: string }; data: Partial<EventRow> }) => {
            const row = this.events.find((event) => event.id === args.where.id);
            if (!row) throw new Error("ausente");
            const previous = { ...row };
            Object.assign(row, args.data);
            this.undo(() => Object.assign(row, previous));
            return row;
        },
        delete: async (args: { where: { id: string } }) => {
            const index = this.events.findIndex((event) => event.id === args.where.id);
            if (index < 0) throw new Error("ausente");
            const [row] = this.events.splice(index, 1);
            this.undo(() => this.events.splice(index, 0, row));
            return row;
        },
    };

    proposal = {
        findFirst: async (args: { where: { id: string; venueId: string } }) => {
            return this.proposals.find((row) => row.id === args.where.id && row.venueId === args.where.venueId) ?? null;
        },
        update: async (args: { where: { id: string }; data: { approved: boolean } }) => {
            const row = this.proposals.find((proposal) => proposal.id === args.where.id);
            if (!row) throw new Error("ausente");
            const previous = row.approved;
            row.approved = args.data.approved;
            this.undo(() => {
                row.approved = previous;
            });
            return row;
        },
    };

    referral = {
        findUnique: async (args: { where: { proposalId: string } }) => {
            return this.referrals.find((row) => row.proposalId === args.where.proposalId) ?? null;
        },
    };

    partnership = { findFirst: async () => ({ rateBps: 800 }) };
    venueRentalCategory = { findMany: async () => [{ id: "film" }] };
    sellerCategoryRate = { findMany: async () => [{ rentalCategoryId: "film", rateBps: 700 }] };
    sellerIncentiveAcceptance = {
        findMany: async () => [1100, 1200, 1300].map((rateBps) => ({
            id: `acceptance-${rateBps}`, versionId: `version-${rateBps}`,
            version: { rentalCategoryId: "film", rateBps, weekdays: rateBps === 1300 ? "5" : "1",
                eventFrom: "2026-06-01", eventThrough: "2026-06-30", confirmThrough: null },
        })),
    };

    partnerCommission = {
        findFirst: async (args: { where: { referralId: string; activeKey?: { not: null } }; orderBy?: { cycle: "desc" } }) => {
            if (args.orderBy?.cycle) {
                return [...this.commissions]
                    .filter((row) => row.referralId === args.where.referralId)
                    .sort((left, right) => right.cycle - left.cycle)[0] ?? null;
            }
            if (this.raceActiveReads) {
                const current = this.activeCommission(args.where.referralId);
                if (!current) {
                    await new Promise<void>((resolve) => {
                        this.activeWaiters.push(resolve);
                        if (this.activeWaiters.length >= 2) {
                            const pending = this.activeWaiters.splice(0);
                            pending.forEach((release) => release());
                        }
                    });
                }
            }
            return this.activeCommission(args.where.referralId);
        },
        create: async (args: { data: Omit<CommissionRow, "id" | "version" | "endedAt">; select?: unknown }) => {
            if (args.data.activeKey && this.commissions.some((row) => row.activeKey === args.data.activeKey)) {
                throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
                    code: "P2002",
                    clientVersion: "5.22.0",
                });
            }
            const row: CommissionRow = { id: `c${++this.seq}`, version: 0, endedAt: null, ...args.data };
            this.commissions.push(row);
            this.undo(() => {
                this.commissions = this.commissions.filter((item) => item.id !== row.id);
            });
            return row;
        },
        updateMany: async (args: {
            where: { id: string; version: number; status?: { in: string[] }; activeKey: string };
            data: { status: string; endedAt?: Date; activeKey?: null; version: { increment: number } };
        }) => {
            const row = this.commissions.find((item) => (
                item.id === args.where.id
                && item.version === args.where.version
                && (!args.where.status || args.where.status.in.includes(item.status))
                && item.activeKey === args.where.activeKey
            ));
            if (!row) return { count: 0 };
            const previous = { ...row };
            row.status = args.data.status;
            if ("endedAt" in args.data) row.endedAt = args.data.endedAt ?? null;
            if ("activeKey" in args.data) row.activeKey = args.data.activeKey ?? null;
            row.version += args.data.version.increment;
            this.undo(() => Object.assign(row, previous));
            return { count: 1 };
        },
    };

    partnerMovement = {
        findMany: async (args: { where: { commissionId: string } }) => {
            return this.movements.filter((row) => row.commissionId === args.where.commissionId);
        },
    };

    partnerAudit = {
        create: async (args: { data: { action: string; commissionId?: string } }) => {
            if (this.failNextAudit) {
                this.failNextAudit = false;
                throw new Error("falha apos gravacao");
            }
            const row = { action: args.data.action, commissionId: args.data.commissionId ?? null };
            this.audits.push(row);
            this.undo(() => {
                this.audits = this.audits.filter((item) => item !== row);
            });
            return row;
        },
    };

    vigente() {
        return this.commissions.filter((row) => row.activeKey && row.status !== "VOID");
    }

    private activeCommission(referralId: string) {
        return this.commissions.find((row) => row.referralId === referralId && row.activeKey) ?? null;
    }

    private findEvent(where: Record<string, unknown>) {
        return this.events.find((event) => {
            if (where.venueId && event.venueId !== where.venueId) return false;
            if (where.proposalId && event.proposalId !== where.proposalId) return false;
            if (typeof where.id === "string" && event.id !== where.id) return false;
            const skipped = where.id as { not?: string } | undefined;
            if (skipped && typeof skipped === "object" && skipped.not === event.id) return false;
            const types = where.type as { in?: string[] } | undefined;
            if (types?.in && !types.in.includes(event.type)) return false;
            const endDate = where.endDate as { gt?: Date } | undefined;
            const startDate = where.startDate as { lt?: Date } | undefined;
            if (endDate?.gt && !(event.endDate > endDate.gt)) return false;
            if (startDate?.lt && !(event.startDate < startDate.lt)) return false;
            return true;
        }) ?? null;
    }
}

const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
const previousWrites = process.env.PARTNER_WRITES_ENABLED;

function at(day: number, hour: number) {
    return new Date(Date.UTC(2026, 5, day, hour, 0, 0));
}

function proposal(id: string, type = "EVENT", rateBps = 1000): { proposal: ProposalRow; referralId: string } {
    return {
        referralId: `ref-${id}`,
        proposal: {
            id,
            venueId: "v1",
            approved: false,
            type,
            basePrice: 15000,
            extraHourPrice: 0,
            extraHoursQty: 0,
            discountPercent: 0,
            startDate: at(1, 12),
            endDate: at(1, 18),
            rentalCategoryId: null,
            optionSet: null,
        },
    };
}

function seed(memory: AgendaMemory, id = "p1", type = "EVENT", rateBps = 1000) {
    const row = proposal(id, type, rateBps);
    memory.proposals.push(row.proposal);
    memory.referrals.push({
        id: row.referralId,
        venueId: "v1",
        partnershipId: "part-1",
        proposalId: id,
        rateBps,
    });
    return row;
}

function repo(memory: AgendaMemory) {
    return new PrismaDateEventRepository(memory.client());
}

describe("apuração da agenda", () => {
    beforeEach(() => {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        process.env.PARTNER_WRITES_ENABLED = "true";
    });

    afterEach(() => {
        restore("PARTNER_ACCESS_ENABLED", previousAccess);
        restore("PARTNER_WRITES_ENABLED", previousWrites);
    });

    it("C12: visita gera zero e duas reservas geram uma obrigação até a última sair", async () => {
        const memory = new AgendaMemory();
        seed(memory);
        const dates = repo(memory);
        const visit = await dates.create(eventInput("p1", "VISIT", 1, 8, 9));
        expect(memory.vigente()).toHaveLength(0);
        expect(memory.proposals[0].approved).toBe(false);
        expect(JSON.stringify(visit)).not.toMatch(/dueCents|rateBps|basisCents|commission/);

        await dates.create(eventInput("p1", "EVENT", 1, 12, 18));
        await dates.create(eventInput("p1", "EVENT", 2, 12, 18));
        expect(memory.vigente()).toHaveLength(1);
        expect(memory.proposals[0].approved).toBe(true);
        expect(memory.commissions[0]).toMatchObject({ status: "DUE", dueCents: 150000n, rateBps: 1000, cycle: 1 });

        await dates.delete(memory.events[1].id);
        expect(memory.vigente()).toHaveLength(1);
        expect(memory.proposals[0].approved).toBe(true);

        await dates.delete(memory.events.find((row) => row.type === "EVENT")!.id);
        expect(memory.vigente()).toHaveLength(0);
        expect(memory.commissions.map((row) => row.status)).toEqual(["VOID"]);
        expect(memory.proposals[0].approved).toBe(false);
        expect(memory.audits.map((row) => row.action)).toEqual(["commission.opened", "commission.voided"]);
    });

    it("C13: troca de tipo permitida reconcilia e a proibida não grava parte", async () => {
        const memory = new AgendaMemory();
        seed(memory);
        const dates = repo(memory);
        const visit = await dates.create(eventInput("p1", "VISIT", 1, 12, 18));
        await dates.update({
            dateEventId: visit!.id,
            data: { type: "EVENT", startDate: at(1, 12), endDate: at(1, 18) },
        });
        expect(memory.vigente()).toHaveLength(1);
        expect(memory.proposals[0].approved).toBe(true);

        await dates.update({
            dateEventId: visit!.id,
            data: { type: "VISIT", startDate: at(1, 12), endDate: at(1, 18) },
        });
        expect(memory.vigente()).toHaveLength(0);
        expect(memory.proposals[0].approved).toBe(false);

        memory.proposals[0].rentalCategoryId = "cat-1";
        memory.proposals[0].type = "EVENT";
        memory.proposals[0].startDate = at(2, 12);
        memory.proposals[0].endDate = at(2, 18);
        const reserved = await dates.create(eventInput("p1", "EVENT", 2, 12, 18));
        await expect(dates.update({
            dateEventId: reserved!.id,
            data: { type: "PRODUCTION", startDate: at(2, 12), endDate: at(2, 18) },
        })).rejects.toBeInstanceOf(HttpBadRequestError);
        expect(memory.events.find((row) => row.id === reserved!.id)?.type).toBe("EVENT");
        expect(memory.vigente()).toHaveLength(1);
    });

    it("C14: modalidades, permuta zerada, opção recusada e período inválido", async () => {
        const memory = new AgendaMemory();
        const dates = repo(memory);
        let day = 3;
        for (const type of ["EVENT", "PRODUCTION", "OVERNIGHT"] as const) {
            seed(memory, type.toLowerCase(), type);
            await dates.create(eventInput(type.toLowerCase(), type, day, 12, 18));
            day += 1;
        }
        seed(memory, "permuta", "BARTER");
        await dates.create(eventInput("permuta", "BARTER", day, 12, 18));
        expect(memory.commissions.filter((row) => row.status === "DUE")).toHaveLength(3);
        expect(memory.commissions.find((row) => row.referralId === "ref-permuta")).toMatchObject({
            status: "ZERO",
            basisCents: 0n,
            dueCents: 0n,
        });

        seed(memory, "opcao");
        memory.proposals.find((row) => row.id === "opcao")!.optionSet = { publishedRevision: 1, selectedOptionId: null };
        await expect(dates.create(eventInput("opcao", "EVENT", 8, 12, 18))).rejects.toBeInstanceOf(HttpBadRequestError);
        expect(memory.events.some((row) => row.proposalId === "opcao")).toBe(false);

        seed(memory, "periodo");
        await expect(dates.create({
            ...eventInput("periodo", "EVENT", 6, 18, 12),
        })).rejects.toBeInstanceOf(HttpBadRequestError);
        expect(memory.commissions.some((row) => row.referralId === "ref-periodo")).toBe(false);
    });

    it("C16: a taxa congelada no envio não muda no fechamento", async () => {
        const memory = new AgendaMemory();
        const dates = repo(memory);
        seed(memory, "antiga", "EVENT", 1000);
        seed(memory, "nova", "EVENT", 500);
        await dates.create(eventInput("antiga", "EVENT", 1, 12, 18));
        await dates.create(eventInput("nova", "EVENT", 2, 12, 18));
        expect(memory.commissions.map((row) => row.dueCents)).toEqual([150000n, 75000n]);
    });

    it("falha depois da gravação desfaz reserva e obrigação", async () => {
        const memory = new AgendaMemory();
        seed(memory);
        memory.failNextAudit = true;
        await expect(repo(memory).create(eventInput("p1", "EVENT", 1, 12, 18))).rejects.toThrow("falha apos gravacao");
        expect(memory.events).toHaveLength(0);
        expect(memory.commissions).toHaveLength(0);
        expect(memory.proposals[0].approved).toBe(false);
    });

    it("duas conexões não geram duas obrigações", async () => {
        const memory = new AgendaMemory();
        seed(memory);
        memory.raceActiveReads = true;
        const dates = repo(memory);
        const results = await Promise.allSettled([
            dates.create(eventInput("p1", "EVENT", 1, 12, 18)),
            dates.create(eventInput("p1", "EVENT", 2, 12, 18)),
        ]);
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        expect(results.filter((result) => result.status === "rejected").map((result) => (result as PromiseRejectedResult).reason)).toEqual([
            expect.any(HttpConflictError),
        ]);
        expect(memory.vigente()).toHaveLength(1);
        expect(memory.events).toHaveLength(1);
    });

    it("C18: reabrir sem pagamento anula o ciclo e o próximo fechamento abre outro", async () => {
        const memory = new AgendaMemory();
        seed(memory);
        const dates = repo(memory);
        const reserved = await dates.create(eventInput("p1", "EVENT", 1, 12, 18));
        await dates.delete(reserved!.id);
        await dates.create(eventInput("p1", "EVENT", 2, 12, 18));
        expect(memory.commissions.map((row) => row.cycle)).toEqual([1, 2]);
        expect(memory.commissions.map((row) => row.status)).toEqual(["VOID", "DUE"]);
        expect(memory.vigente()).toHaveLength(1);
        expect(memory.movements).toHaveLength(0);
    });

    it("C19: reabertura paga conserva o movimento e não abre outra quitação", async () => {
        const memory = new AgendaMemory();
        seed(memory);
        const dates = repo(memory);
        const reserved = await dates.create(eventInput("p1", "EVENT", 1, 12, 18));
        const paid = memory.commissions[0];
        paid.status = "PAID";
        memory.movements.push({ commissionId: paid.id, kind: "PAY", amountCents: paid.dueCents });
        await dates.delete(reserved!.id);
        expect(memory.commissions[0]).toMatchObject({ status: "REVIEW", dueCents: 150000n, activeKey: "ref-p1" });
        expect(memory.movements).toEqual([{ commissionId: paid.id, kind: "PAY", amountCents: 150000n }]);
        expect(() => assertCommissionPayable(memory.commissions[0].status)).toThrow(HttpConflictError);
        await dates.create(eventInput("p1", "EVENT", 2, 12, 18));
        expect(memory.commissions).toHaveLength(1);
        expect(memory.vigente()).toHaveLength(1);
    });

    it("não abre rota nem devolve dado financeiro da agenda", () => {
        const router = readFileSync(resolve(__dirname, "../../router/dateEvent.ts"), "utf8");
        const repository = readFileSync(resolve(__dirname, "../../repositories/in-prisma/date-event-in-prisma-repository.ts"), "utf8");
        const client = readFileSync(resolve(__dirname, "../../services/prisma-client.ts"), "utf8");
        expect(router).toMatch(/createSameDay/);
        expect(router).toMatch(/createOvernigth/);
        expect(router).toMatch(/updateSameDay/);
        expect(router).toMatch(/delete\/:dateEventId/);
        expect(router).not.toMatch(/commission|reconcile|ledger/);
        expect(repository).toMatch(/assertProposalOptionClosure/);
        expect(repository).toMatch(/reconcileAgendaObligation/);
        expect(client).not.toMatch(/partnerCommission|reconcileAgendaObligation/);
    });

    it("grava o melhor incentivo para o dia do evento e preserva o valor na remarcação", async () => {
        const memory = new AgendaMemory();
        seed(memory, "p1", "PRODUCTION", 800);
        memory.referrals[0].sellerIncentives = true;
        memory.proposals[0].rentalCategoryId = "film";
        const agenda = repo(memory);
        const event = await agenda.create(eventInput("p1", "PRODUCTION", 1, 12, 18));
        expect(event).not.toBeNull();
        expect(memory.commissions).toHaveLength(1);
        expect(memory.commissions[0]).toMatchObject({
            rateBps: 1200, rateOrigin: "INCENTIVE", rentalCategoryId: "film",
            incentiveVersionId: "version-1200", dueCents: 180000n,
        });
        memory.proposals[0].startDate = at(5, 12);
        memory.proposals[0].endDate = at(5, 18);
        await agenda.update({ dateEventId: event!.id, data: { startDate: at(5, 12), endDate: at(5, 18) } });
        expect(memory.commissions).toHaveLength(1);
        expect(memory.commissions[0]).toMatchObject({ status: "REVIEW", rateBps: 1200, dueCents: 180000n });
    });

    it("com a escrita desligada a agenda segue sem obrigação", async () => {
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        const memory = new AgendaMemory();
        seed(memory);
        await repo(memory).create(eventInput("p1", "EVENT", 1, 12, 18));
        expect(memory.proposals[0].approved).toBe(true);
        expect(memory.commissions).toHaveLength(0);
    });
});

function eventInput(proposalId: string, type: "VISIT" | "EVENT" | "PRODUCTION" | "BARTER" | "OVERNIGHT", day: number, start: number, end: number) {
    return {
        userId: "user-1",
        username: "Ana",
        venueId: "v1",
        proposalId,
        data: {
            title: type,
            type,
            startDate: at(day, start),
            endDate: at(day, end),
        },
    };
}

function restore(name: "PARTNER_ACCESS_ENABLED" | "PARTNER_WRITES_ENABLED", value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}
