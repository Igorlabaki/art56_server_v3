import { describe, expect, it } from "vitest";
import { sellerActivationFromAudit } from "./seller-activation";
import { aggregateSellerCommissions, InvalidSellerReportCursor, sellerReportWindow } from "./seller-report-tabs";

const activation = new Date("2026-08-18T02:59:59Z");
const query = { year: "2026", month: "08", tab: "comissoes" } as const;

describe("relatório do vendedor por aba", () => {
    it("recorta por dia civil em São Paulo e deixa separado o período anterior ao vínculo", () => {
        expect(sellerReportWindow(query, activation)).toMatchObject({
            activeSince: "2026-08-17", status: "ok",
            period: { start: "2026-08-17", end: "2026-09-01" },
        });
        expect(sellerReportWindow({ ...query, month: "07" }, activation)).toMatchObject({ status: "before-activation" });
        expect(sellerReportWindow(query, null)).toMatchObject({ status: "activation-unknown" });
    });

    it("usa auditoria de ativação, preserva a primeira data e não adivinha uma reativação", () => {
        const draft = { action: "CREATE_SELLER", before: null, after: { enabled: false }, createdAt: new Date("2026-08-01") };
        const enabled = { action: "UPDATE_SELLER", before: { enabled: false }, after: { enabled: true }, createdAt: activation };
        const reactivation = { action: "SELLER_APPLICATION_ACCEPTED", before: null, after: {}, createdAt: new Date("2026-09-10") };
        expect(sellerActivationFromAudit([draft]).knownInactive).toBe(true);
        expect(sellerActivationFromAudit([draft, enabled, reactivation]).date).toEqual(activation);
        expect(sellerActivationFromAudit([reactivation])).toEqual({ date: null, knownInactive: false });
        expect(sellerActivationFromAudit([{ ...reactivation, after: { createdPartnership: true } }]).date).toEqual(reactivation.createdAt);
    });

    it("preserva saldo fora do período e vincula a paginação à casa, vendedor e janela", () => {
        const rows = Array.from({ length: 11 }, (_, i) => ({
            id: `internal-${i}`, reference: `ref-${i}`, category: null, closedDate: "2026-08-18", endedDate: null,
            status: "DUE" as const, rateBps: 1000, basisCents: 10000n, dueCents: 1000n,
            movements: [{ id: `payment-${i}`, kind: "PAY" as const, effectiveDate: "2026-09-01", amountCents: 100n }],
        }));
        const read = (cursor?: string, scope = "house:seller") => aggregateSellerCommissions(
            rows, { ...query, cursor }, "2026-08-17", "2026-09-01", "2026-09-01", scope,
        );
        const first = read();
        expect(first).toMatchObject({ generatedCents: "11000", netReceivedCents: "0", currentPendingCents: "9900" });
        expect(first.statement.items).toHaveLength(10);
        expect(JSON.stringify(first.statement)).not.toContain("internal-");
        const cursor = first.statement.nextCursor ?? undefined;
        expect(read(cursor).statement.items).toHaveLength(1);
        expect(() => read(cursor, "house:someone")).toThrow(InvalidSellerReportCursor);
        expect(() => read(cursor, "elsewhere:seller")).toThrow(InvalidSellerReportCursor);
    });
});
