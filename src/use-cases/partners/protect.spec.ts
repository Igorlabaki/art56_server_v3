import { readFileSync } from "fs";
import { resolve } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { assertCommissionPayable, assertProposalHistoryKept, inspectVenueCommissions, protectClosedCommission } from "./protect";

type Row = {
    id: string;
    venueId: string;
    type: string;
    basePrice: number;
    extraHourPrice: number;
    extraHoursQty: number;
    discountPercent: number;
};

type Commission = {
    id: string;
    venueId: string;
    referralId: string;
    cycle: number;
    status: string;
    version: number;
    basisCents: bigint;
    dueCents: bigint;
    activeKey: string | null;
};

function fixture() {
    const proposal: Row = {
        id: "p1",
        venueId: "v1",
        type: "EVENT",
        basePrice: 15000,
        extraHourPrice: 0,
        extraHoursQty: 0,
        discountPercent: 0,
    };
    const commission: Commission = {
        id: "c1",
        venueId: "v1",
        referralId: "ref-1",
        cycle: 1,
        status: "DUE",
        version: 0,
        basisCents: 1500000n,
        dueCents: 150000n,
        activeKey: "ref-1",
    };
    const movements = [{ commissionId: "c1", kind: "PAY" as const, amountCents: 150000n }];
    const audits: string[] = [];
    const db = {
        proposal: {
            findFirst: async () => proposal,
        },
        referral: {
            findUnique: async () => ({ id: "ref-1", venueId: "v1", partnershipId: "part-1", proposalId: "p1" }),
        },
        partnerCommission: {
            findFirst: async () => (commission.activeKey ? commission : null),
            count: async () => 1,
            findMany: async () => [{ ...commission, referral: { proposalId: "p1" } }],
            updateMany: async (args: { where: { version: number }; data: { status: string; version: { increment: number } } }) => {
                if (args.where.version !== commission.version) return { count: 0 };
                commission.status = args.data.status;
                commission.version += args.data.version.increment;
                return { count: 1 };
            },
        },
        partnerAudit: {
            create: async (args: { data: { action: string } }) => {
                audits.push(args.data.action);
            },
        },
    };
    return { proposal, commission, movements, audits, db: db as never };
}

const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
const previousWrites = process.env.PARTNER_WRITES_ENABLED;

describe("proteção da comissão fechada", () => {
    beforeEach(() => {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        process.env.PARTNER_WRITES_ENABLED = "true";
    });

    afterEach(() => {
        if (previousAccess === undefined) delete process.env.PARTNER_ACCESS_ENABLED;
        else process.env.PARTNER_ACCESS_ENABLED = previousAccess;
        if (previousWrites === undefined) delete process.env.PARTNER_WRITES_ENABLED;
        else process.env.PARTNER_WRITES_ENABLED = previousWrites;
    });

    it("C17: edição depois do fechamento preserva a base e bloqueia a baixa", async () => {
        const { proposal, commission, movements, audits, db } = fixture();
        commission.status = "PAID";
        await protectClosedCommission(db, "p1", { discountPercent: 10, basePrice: proposal.basePrice });
        expect(commission).toMatchObject({ status: "REVIEW", basisCents: 1500000n, dueCents: 150000n });
        expect(movements).toEqual([{ commissionId: "c1", kind: "PAY", amountCents: 150000n }]);
        expect(audits).toEqual(["commission.divergence"]);
        expect(() => assertCommissionPayable(commission.status)).toThrow(HttpConflictError);

        const services = fixture();
        await protectClosedCommission(services.db, "p1", { servicesChanged: true });
        expect(services.commission).toMatchObject({ status: "REVIEW", basisCents: 1500000n, dueCents: 150000n });
        const options = readFileSync(resolve(__dirname, "../proposal/proposal-options.ts"), "utf8");
        const servicesRevision = readFileSync(resolve(__dirname, "../proposal/proposal-service-revision.ts"), "utf8");
        expect(options).toMatch(/protectClosedCommission/);
        expect(servicesRevision).toMatch(/protectClosedCommission/);
    });

    it("C20: exclusão e troca de tipo com histórico são bloqueadas", async () => {
        const { commission, db } = fixture();
        await expect(assertProposalHistoryKept(db, "p1")).rejects.toBeInstanceOf(HttpConflictError);
        await expect(protectClosedCommission(db, "p1", { type: "BARTER" })).rejects.toBeInstanceOf(HttpConflictError);
        expect(commission).toMatchObject({ status: "DUE", basisCents: 1500000n, dueCents: 150000n });

        const contact = readFileSync(resolve(__dirname, "../../repositories/in-prisma/contact-in-prisma-repository.ts"), "utf8");
        const access = readFileSync(resolve(__dirname, "../../repositories/in-prisma/partner-access-in-prisma-repository.ts"), "utf8");
        const proposal = readFileSync(resolve(__dirname, "../../repositories/in-prisma/proposal-in-prisma-repository.ts"), "utf8");
        const wallClock = readFileSync(resolve(__dirname, "../../functions/wall-clock-datetime.ts"), "utf8");
        const updateConfig = access.slice(access.indexOf("async updateConfig"), access.indexOf("async rotateSecret"));
        expect(contact).toMatch(/partnerHistory/);
        expect(updateConfig).not.toMatch(/partnerCommission|commission\.delete/);
        expect(access).toMatch(/countBalances/);
        expect(proposal).toMatch(/assertProposalHistoryKept/);
        expect(proposal).toMatch(/protectClosedCommission/);
        expect(wallClock).not.toMatch(/partnerCommission|protectClosedCommission/);
    });

    it("detecta divergência controlada sem reescrever a obrigação", async () => {
        const { commission, db } = fixture();
        commission.basisCents = 100n;
        const [row] = await inspectVenueCommissions(db, "v1");
        expect(row).toMatchObject({
            divergent: true,
            basisCents: 100n,
            dueCents: 150000n,
            observedBasisCents: 1500000n,
            status: "DUE",
        });
        expect(commission.basisCents).toBe(100n);
        expect(commission.dueCents).toBe(150000n);
    });
});
