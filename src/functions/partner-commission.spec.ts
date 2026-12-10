import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { applyProposalDiscount } from "./proposal-discount";
import {
    brlDecimalToCents,
    centsToApiString,
    centsToBrlDecimal,
    commissionBasisCents,
    commissionCents,
    deriveObligation,
    derivePartnerLedger,
    percentToBps,
    sumCommissionCents,
} from "./partner-commission";

describe("comissão de parceria", () => {
    it("C15: R$ 15.000 a 10% gera 150000 centavos e o meio centavo sobe", () => {
        expect(brlDecimalToCents("15000")).toBe(1500000n);
        expect(brlDecimalToCents("15000.00")).toBe(1500000n);
        expect(brlDecimalToCents("15000,00")).toBe(1500000n);
        expect(percentToBps("10")).toBe(1000);
        const due = commissionCents(1500000n, 1000);
        expect(due).toBe(150000n);
        expect(centsToApiString(due)).toBe("150000");
        expect(centsToBrlDecimal(due)).toBe("1500.00");
        expect(brlDecimalToCents("0.005")).toBe(1n);

        const lines = sumCommissionCents([
            { basisCents: 5n, rateBps: 1000 },
            { basisCents: 5n, rateBps: 1000 },
        ]);
        expect(lines).toBe(2n);
        expect(commissionCents(10n, 1000)).toBe(1n);
        expect(lines).not.toBe(commissionCents(10n, 1000));
    });

    it("deriva base sem serviço e saldos por obrigação", () => {
        const basis = commissionBasisCents({
            location: "14000",
            extraHour: "500",
            discountPercent: "10",
            services: "2000",
        });
        expect(basis).toBe(1305000n);
        expect(commissionCents(basis, 1000)).toBe(130500n);
        expect(commissionBasisCents({
            location: "14000",
            extraHour: "500",
            discountPercent: "10",
            barter: true,
        })).toBe(0n);

        const due = deriveObligation({
            status: "DUE",
            dueCents: 100n,
            ended: false,
            movements: [],
        });
        const review = deriveObligation({
            status: "REVIEW",
            dueCents: 100n,
            ended: false,
            reason: "preço",
            movements: [{ kind: "PAY", amountCents: 100n }],
        });
        const ledger = derivePartnerLedger([
            { status: "DUE", dueCents: 100n, ended: false, movements: [] },
            { status: "REVIEW", dueCents: 100n, ended: false, reason: "preço", movements: [{ kind: "PAY", amountCents: 100n }] },
            { status: "VOID", dueCents: 40n, ended: true, movements: [] },
        ]);
        expect(due.pending).toBe(100n);
        expect(review.pending).toBe(0n);
        expect(review.review).toEqual({ contested: 100n, alreadyPaid: 100n, reason: "preço" });
        expect(ledger.pending).toBe(100n);
        expect(ledger.voided).toBe(40n);
        expect(ledger.netPaid).toBe(100n);
        expect(ledger.inReview).toEqual({ contested: 100n, alreadyPaid: 100n });
        expect(ledger.generatedGross).toBe(240n);
        expect(ledger.generatedValid).toBe(100n);
    });

    it("não recalcula o preço comercial", () => {
        const source = readFileSync(resolve(__dirname, "partner-commission.ts"), "utf8");
        expect(source).not.toMatch(/proposal-amounts|proposal-discount/);
        const commercial = applyProposalDiscount(17000, 10);
        commissionCents(brlDecimalToCents("15000"), percentToBps("10"));
        expect(commercial).toEqual({ discountPercent: 10, discountAmount: 1700, totalAmount: 15300 });
        expect(() => percentToBps("100.01")).toThrow();
    });
});
