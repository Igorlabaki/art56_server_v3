import { createServer } from "http";
import { AddressInfo } from "net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { partnerDigestEquals, partnerTokenDigest } from "../../functions/partner-credential";
import { sellerAuthRoutes } from "../../router/seller-auth";
import { SellerAuthStore, SellerSessionRow } from "./seller-auth";
import { sellerActivationFromAudit } from "./seller-activation";
import {
    aggregateSellerCommissions, InvalidSellerReportCursor, sellerReportQuerySchema, sellerReportWindow, SellerTabQuery,
} from "./seller-report-tabs";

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
            id: `internal-${i}`, reference: `ref-${i}`, eventLabel: "Festa", publicRef: `pub-${i}`, category: null,
            closedDate: "2026-08-18", endedDate: null,
            status: "DUE" as const, rateBps: 1000, basisCents: 10000n, dueCents: 1000n,
            movements: [{ id: `payment-${i}`, kind: "PAY" as const, effectiveDate: "2026-09-01", amountCents: 100n }],
        }));
        const read = (cursor?: string, scope = "house:seller") => aggregateSellerCommissions(
            rows, { ...query, cursor }, "2026-08-17", "2026-09-01", "2026-09-01", scope,
        );
        const first = read();
        expect(first).toMatchObject({ generatedCents: "11000", netReceivedCents: "0", currentPendingCents: "9900" });
        expect(first.statement.items).toHaveLength(10);
        expect(first.statement.items[0]).toMatchObject({ pendingAmountCents: "900", kind: "ACCRUAL" });
        expect(JSON.stringify(first.statement)).not.toContain("internal-");
        const cursor = first.statement.nextCursor ?? undefined;
        expect(read(cursor).statement.items).toHaveLength(1);
        expect(() => read(cursor, "house:someone")).toThrow(InvalidSellerReportCursor);
        expect(() => read(cursor, "elsewhere:seller")).toThrow(InvalidSellerReportCursor);
    });

    it("representa repasse posterior, estorno e saldo parcial sem alterar os agregados do período", () => {
        const page = aggregateSellerCommissions([
            {
                id: "ciclo", reference: "ref-interna", eventLabel: "Café da manhã", publicRef: "Pub-Água",
                category: null, closedDate: "2026-08-10", endedDate: null, status: "DUE", rateBps: 1000,
                basisCents: 10000n, dueCents: 1000n,
                movements: [
                    { id: "depois", kind: "PAY", effectiveDate: "2026-09-15", amountCents: 200n },
                    { id: "repasse", kind: "PAY", effectiveDate: "2026-08-20", amountCents: 400n },
                    { id: "estorno", kind: "REVERSE", effectiveDate: "2026-08-25", amountCents: 100n },
                ],
            },
        ], query, "2026-08-01", "2026-09-01", "2026-09-20", "house:seller");
        expect(page).toMatchObject({ generatedCents: "1000", netReceivedCents: "300", currentPendingCents: "500" });
        expect(page.statement.items.map((item) => [item.kind, item.date, item.amountCents, item.pendingAmountCents])).toEqual([
            ["REVERSE", "2026-08-25", "-100", "500"],
            ["PAY", "2026-08-20", "400", "500"],
            ["ACCRUAL", "2026-08-10", "1000", "500"],
        ]);
        expect(page.statement.items.every((item) => item.reference === "ref-interna" && item.publicRef === "Pub-Água" && item.eventLabel === "Café da manhã")).toBe(true);
        expect(JSON.stringify(page)).not.toContain("Cliente privado");
    });

    it("busca sem caixa nem acento, isola categoria ausente e mantém os KPIs do relatório", () => {
        const rows = [
            ...Array.from({ length: 11 }, (_, index) => ({
                id: `ausente-${index}`, reference: `segredo-${index}`, eventLabel: "Festa", publicRef: `pub-${index}`,
                category: null, closedDate: "2026-08-18", endedDate: null, status: "DUE" as const, rateBps: 800,
                basisCents: 1000n, dueCents: 100n, movements: [],
            })),
            {
                id: "casamento", reference: "cliente-privado", eventLabel: "Casamento", publicRef: "ref-publica",
                category: "WEDDING", closedDate: "2026-08-19", endedDate: null, status: "PAID" as const, rateBps: 1200,
                basisCents: 5000n, dueCents: 600n,
                movements: [{ id: "pago", kind: "PAY" as const, effectiveDate: "2026-08-28", amountCents: 600n }],
            },
        ];
        const read = (extra: Partial<SellerTabQuery> = {}) => aggregateSellerCommissions(
            rows, { ...query, ...extra }, "2026-08-01", "2026-09-01", "2026-08-31", "house:seller",
        );
        const open = read();
        expect(open).toMatchObject({ generatedCents: "1700", netReceivedCents: "600", currentPendingCents: "1100" });
        expect(open.categoryOptions).toEqual([{ key: "WEDDING" }, { key: "NONE" }]);
        const absent = read({ category: "NONE", q: "  FÉSTA " });
        expect(absent.statement.items).toHaveLength(10);
        expect(absent.statement.items.every((item) => item.category === null && item.eventLabel === "Festa")).toBe(true);
        expect(absent.categoryOptions).toEqual(open.categoryOptions);
        expect(absent).toMatchObject({ generatedCents: "1700", netReceivedCents: "600", currentPendingCents: "1100" });
        expect(read({ q: "casamento", status: "PAID" }).statement.items.map((item) => item.kind)).toEqual(["PAY", "ACCRUAL"]);
        expect(read({ q: "cliente-privado" }).statement.items).toEqual([]);
        expect(read({ q: "ref-publica" }).statement.items).toHaveLength(2);
        const next = read({ category: "NONE", q: "  FÉSTA ", cursor: absent.statement.nextCursor ?? undefined });
        expect(next.statement.items).toHaveLength(1);
        expect(next.statement.nextCursor).toBeNull();
    });

    it("recusa cursor inválido, de outro filtro ou de outro vínculo", () => {
        const rows = [{
            id: "ciclo", reference: "ref", eventLabel: "Festa", publicRef: "pub", category: "WEDDING",
            closedDate: "2026-08-18", endedDate: null, status: "DUE" as const, rateBps: 1000,
            basisCents: 1000n, dueCents: 100n, movements: [],
        }];
        const read = (extra: Partial<SellerTabQuery> = {}, scope = "house:seller") => aggregateSellerCommissions(
            rows, { ...query, ...extra }, "2026-08-01", "2026-09-01", "2026-08-31", scope,
        );
        const cursor = read().statement.nextCursor;
        expect(cursor).toBeNull();
        const issued = read({ status: "DUE" });
        expect(issued.statement.items).toHaveLength(1);
        const pageCursor = aggregateSellerCommissions(
            Array.from({ length: 11 }, (_, index) => ({ ...rows[0], id: `ciclo-${index}` })),
            { ...query, status: "DUE" }, "2026-08-01", "2026-09-01", "2026-08-31", "house:seller",
        ).statement.nextCursor ?? "";
        expect(() => read({ status: "DUE", cursor: "ab".repeat(32) })).toThrow(InvalidSellerReportCursor);
        expect(() => read({ status: "PAID", cursor: pageCursor })).toThrow(InvalidSellerReportCursor);
        expect(() => read({ status: "DUE", cursor: pageCursor }, "house:other")).toThrow(InvalidSellerReportCursor);
    });
});

describe("consulta do extrato", () => {
    it("conserva o período antigo e só aceita filtros na aba de comissões", () => {
        expect(sellerReportQuerySchema.parse({ year: "2026", month: "08", tab: "comissoes" })).toMatchObject({
            year: "2026", month: "08", tab: "comissoes",
        });
        expect(sellerReportQuerySchema.parse({
            year: "2026", tab: "comissoes", status: "", category: " NONE ", q: "  café  ",
        })).toMatchObject({ status: undefined, category: "NONE", q: "café" });
        expect(() => sellerReportQuerySchema.parse({ year: "2026", tab: "orcamentos", status: "DUE" })).toThrow();
        expect(() => sellerReportQuerySchema.parse({ year: "2026", tab: "comissoes", q: "a".repeat(101) })).toThrow();
        expect(() => sellerReportQuerySchema.parse({ year: "2026", tab: "comissoes", status: "PAGA" })).toThrow();
    });
});

describe("GET /seller-auth/reports", () => {
    const servers: Array<{ close: () => Promise<void> }> = [];
    afterEach(async () => {
        await Promise.all(servers.splice(0).map((server) => server.close()));
    });

    function store(reportTab: NonNullable<SellerAuthStore["reportTab"]>, session = "token"): SellerAuthStore {
        const digest = partnerTokenDigest(session);
        const panel: SellerSessionRow = {
            kind: "PANEL", venueId: "venue-1", partnershipId: "seller-1",
            expiresAt: "2099-01-01T00:00:00.000Z", revokedAt: null, allowedIds: null, googleSub: "sub",
        };
        return {
            listCandidates: async () => [],
            bindGoogleId: async () => "other",
            insertSession: async () => undefined,
            findSession: async (value) => partnerDigestEquals(value, digest) ? panel : null,
            revokeSession: async () => undefined,
            stillActive: async () => null,
            projection: async () => null,
            ordersFor: async () => [],
            reportTab,
        };
    }

    async function listen(reportTab: NonNullable<SellerAuthStore["reportTab"]>) {
        const app = express();
        app.use("/seller-auth", sellerAuthRoutes(store(reportTab)));
        const server = createServer(app);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) });
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}/seller-auth/reports`;
    }

    it("entrega o extrato da sessão e recusa cursor ou filtro inválido", async () => {
        let scope: { partnershipId?: string; venueId?: string } | undefined;
        let query: SellerTabQuery | undefined;
        const url = await listen(async (requested, received) => {
            scope = requested;
            query = received;
            if (received.cursor) throw new InvalidSellerReportCursor();
            return {
                venueName: "Casa",
                logoUrl: "https://cdn.example/casa.png",
                slogan: "Festas com vista",
                proposalPrimaryColor: "#0f766e",
                proposalSecondaryColor: "#f59e0b",
                proposalTextColor: "#ffffff",
                activeSince: "2026-08-17", status: "ok", tab: "comissoes",
                period: { year: "2026", month: 8, start: "2026-08-17", end: "2026-09-01" },
                data: aggregateSellerCommissions([{
                    id: "ciclo", reference: "ref-interna", eventLabel: "Café", publicRef: "pub", category: null,
                    closedDate: "2026-08-18", endedDate: null, status: "DUE", rateBps: 1000,
                    basisCents: 1000n, dueCents: 100n, movements: [],
                }], received, "2026-08-17", "2026-09-01", "2026-08-31", `${requested.venueId}:${requested.partnershipId}`),
            };
        });
        const denied = await fetch(`${url}?year=2026&month=08&tab=comissoes`);
        expect(denied.status).toBe(401);
        const response = await fetch(`${url}?year=2026&month=08&tab=comissoes&status=DUE&category=%20NONE%20&q=%20caf%C3%A9%20`, {
            headers: { "x-seller-session": "token" },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(scope).toEqual({ partnershipId: "seller-1", venueId: "venue-1" });
        expect(query).toMatchObject({ status: "DUE", category: "NONE", q: "café" });
        const body = await response.json() as {
            venueName: string;
            logoUrl: string | null;
            slogan: string | null;
            proposalPrimaryColor: string | null;
            proposalSecondaryColor: string | null;
            proposalTextColor: string | null;
            data: { statement: { items: Array<{ publicRef: string; reference: string }> } };
        };
        expect(body).toMatchObject({
            venueName: "Casa",
            logoUrl: "https://cdn.example/casa.png",
            slogan: "Festas com vista",
            proposalPrimaryColor: "#0f766e",
            proposalSecondaryColor: "#f59e0b",
            proposalTextColor: "#ffffff",
        });
        expect(body.data.statement.items.map((item) => [item.reference, item.publicRef])).toEqual([["ref-interna", "pub"]]);
        expect(JSON.stringify(body)).not.toContain("Cliente privado");
        const cursor = await fetch(`${url}?year=2026&month=08&tab=comissoes&cursor=${"ab".repeat(32)}`, {
            headers: { "x-seller-session": "token" },
        });
        expect(cursor.status).toBe(400);
        const invalid = await fetch(`${url}?year=2026&tab=orcamentos&status=DUE`, { headers: { "x-seller-session": "token" } });
        expect(invalid.status).toBe(400);
    });

    it("devolve so a marca da casa da sessao", async () => {
        const url = await listen(async (requested) => ({
            venueName: requested.venueId === "venue-1" ? "Casa A" : "Casa B",
            logoUrl: requested.venueId === "venue-1" ? "https://cdn.example/a.png" : "https://cdn.example/b.png",
            slogan: requested.venueId === "venue-1" ? "Marca A" : "Marca B",
            proposalPrimaryColor: requested.venueId === "venue-1" ? "#0f766e" : "#9f1239",
            proposalSecondaryColor: null,
            proposalTextColor: null,
            activeSince: "2026-08-17",
            status: "ok" as const,
            tab: "orcamentos" as const,
            period: { year: "2026", month: 8, start: "2026-08-17", end: "2026-09-01" },
            data: { indicated: 1, approved: 1, conversionRate: 1, categories: [], series: [] },
        }));
        const response = await fetch(`${url}?year=2026&month=08&tab=orcamentos`, {
            headers: { "x-seller-session": "token" },
        });
        expect(response.status).toBe(200);
        const body = await response.json() as { venueName: string; logoUrl: string; slogan: string; proposalPrimaryColor: string };
        expect(body).toMatchObject({
            venueName: "Casa A",
            logoUrl: "https://cdn.example/a.png",
            slogan: "Marca A",
            proposalPrimaryColor: "#0f766e",
        });
        expect(JSON.stringify(body)).not.toContain("Casa B");
        expect(JSON.stringify(body)).not.toContain("cdn.example/b.png");
    });
});
