import { describe, expect, it } from "vitest";
import { partnerDigestEquals, partnerTokenDigest } from "../../functions/partner-credential";
import { PortalOrder } from "../partners/portal";
import { readSellerReport, SellerAuthStore, SellerSessionRow } from "./seller-auth";
import { sellerReport, SellerReportDateError } from "./seller-report";

const NOW = new Date("2026-12-12T15:00:00.000Z");

function order(partial: Partial<PortalOrder> & { date: string; referralId?: string }): PortalOrder {
    return {
        referralId: partial.referralId ?? "r1",
        event: "Festa",
        date: partial.date,
        closed: partial.closed ?? false,
        rateBps: 1000,
        basisCents: 0n,
        dueCents: 0n,
        status: "DUE",
        generatedCents: partial.generatedCents ?? 0n,
        voidCents: 0n,
        paidCents: partial.paidCents ?? 0n,
        pendingCents: partial.pendingCents ?? 0n,
        reviewCents: 0n,
    };
}

describe("relatório do vendedor", () => {
    const mine = [
        order({ referralId: "a", date: "2026-03-02", closed: true, generatedCents: 1000n, pendingCents: 400n, paidCents: 600n }),
        order({ referralId: "b", date: "2026-04-01", generatedCents: 50n }),
        order({ referralId: "c", date: "2025-03-09", generatedCents: 999n }),
    ];
    const other = [order({ referralId: "z", date: "2026-03-02", generatedCents: 8000n, closed: true })];

    it("filtra o mês, o ano e devolve zeros quando o período não tem dados", () => {
        expect(sellerReport(mine, "2026", "03")).toEqual({
            requests: 1,
            closed: 1,
            generated: "1000",
            pending: "400",
            paid: "600",
        });
        expect(sellerReport(mine, "2026", "")).toMatchObject({ requests: 2, generated: "1050" });
        expect(sellerReport(mine, "2024", "")).toEqual({
            requests: 0,
            closed: 0,
            generated: "0",
            pending: "0",
            paid: "0",
        });
    });

    it("não soma o outro vendedor e recusa data que não é dia de calendário", async () => {
        const digest = partnerTokenDigest("sessao");
        const books = new Map<string, PortalOrder[]>([["seller-1", mine], ["seller-2", other]]);
        const store = {
            async findSession(given: Buffer): Promise<SellerSessionRow | null> {
                if (!partnerDigestEquals(given, digest)) return null;
                return {
                    kind: "PANEL",
                    venueId: "venue-1",
                    partnershipId: "seller-1",
                    expiresAt: "2026-12-22T15:00:00.000Z",
                    revokedAt: null,
                    allowedIds: null,
                    googleSub: null,
                };
            },
            async ordersFor(partnershipId: string) {
                return books.get(partnershipId) ?? null;
            },
        };
        const report = await readSellerReport(store as SellerAuthStore, "sessao", { year: "2026", month: "03" }, NOW);
        expect(report.generated).toBe("1000");
        expect(report.requests).toBe(1);
        expect(() => sellerReport([order({ date: "2026-12-12T15:00:00.000Z" })], "2026", "")).toThrow(SellerReportDateError);
        expect(() => sellerReport([order({ date: "2026-12-12T15:00:00.000Z" })], "2026", "")).toThrow("2026-12-12T15:00:00.000Z");
    });
});
