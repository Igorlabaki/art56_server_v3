import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sellerAccountRoutes } from "../../router/seller-marketplace";
import { applicationActions, countPendingSellerApplications, nextApplicationTurn, sellerReactivationCandidate } from "./seller-applications";
import { legacySellerClaims, sellerAccountCapabilities, sellerFeatures } from "./seller-account";
import { discoverVenues, encodeMarketCursor, profileMetrics, readMarketCursor, SELLER_DISCOVERY_MIN_SAMPLE } from "./seller-discovery";

describe("turnos de negociação bilateral", () => {
    it.each(["SELLER", "VENUE"] as const)("encerra aceites com origem %s", (initiatorKind) => {
        const other = initiatorKind === "SELLER" ? "VENUE" : "SELLER";
        const initial = { status: "PENDING_RESPONSE", initiatorKind, awaitingActorKind: other } as const;
        expect(applicationActions(initial, initiatorKind)).toEqual(["withdraw"]);
        expect(nextApplicationTurn(initial, other, "accept")).toEqual({ status: "ACCEPTED", awaitingActorKind: null, terminal: true });
        const counter = { ...initial, ...nextApplicationTurn(initial, other, "counter") };
        expect(counter.awaitingActorKind).toBe(initiatorKind);
        expect(nextApplicationTurn(counter, initiatorKind, "accept").status).toBe("ACCEPTED");
        expect(() => nextApplicationTurn(counter, initiatorKind, "counter")).toThrow();
        expect(() => nextApplicationTurn(counter, other, "accept")).toThrow();
    });

    it("conta propostas em aberto que aguardam resposta no escopo de cada parte", async () => {
        const count = vi.fn().mockResolvedValue(2);
        const db = { sellerApplication: { count } };
        const status = { in: ["PENDING_RESPONSE", "COUNTERED"] };

        await expect(countPendingSellerApplications(db as never, { kind: "VENUE", id: "manager", venueId: "venue-1" })).resolves.toBe(2);
        await expect(countPendingSellerApplications(db as never, { kind: "SELLER", id: "seller-1" })).resolves.toBe(2);
        expect(count).toHaveBeenNthCalledWith(1, { where: { venueId: "venue-1", awaitingActorKind: "VENUE", status } });
        expect(count).toHaveBeenNthCalledWith(2, { where: { sellerAccountId: "seller-1", awaitingActorKind: "SELLER", status } });
    });
});

describe("reconciliação sem apropriação por e-mail", () => {
    const account = { sub: "subject", email: "contato@example.test", authoritativeEmail: true };
    const base = { sellerEmail: account.email, sellerGoogleId: null, sellerAccountId: null };
    it("associa sub já fixado e fichas Gmail/Workspace sem ambiguidade", () => {
        const rows = [
            { ...base, id: "a", venueId: "one", sellerGoogleId: account.sub },
            { ...base, id: "b", venueId: "two" },
            { ...base, id: "c", venueId: "three" },
            { ...base, id: "d", venueId: "three", sellerGoogleId: "another" },
        ];
        expect(legacySellerClaims(rows, "account", account).map(({ id }) => id)).toEqual(["a", "b"]);
        expect(legacySellerClaims(rows, "account", { ...account, authoritativeEmail: false }).map(({ id }) => id)).toEqual(["a"]);
    });
});

describe("projeções e cursores do catálogo", () => {
    const now = new Date("2026-12-13T12:00:00Z");
    it("suprime valores privados e amostras pequenas e usa a mesma coorte", () => {
        expect(SELLER_DISCOVERY_MIN_SAMPLE).toBe(5);
        expect(profileMetrics({ requests: 3, closed: 2, minSample: SELLER_DISCOVERY_MIN_SAMPLE }, now)).not.toHaveProperty("closed");
        expect(profileMetrics({ requests: 4, closed: 1, minSample: SELLER_DISCOVERY_MIN_SAMPLE }, now).state).toBe("INSUFFICIENT_SAMPLE");
        expect(profileMetrics({ requests: 0, closed: 0, minSample: SELLER_DISCOVERY_MIN_SAMPLE, isNew: true }, now).state).toBe("NEW");
        expect(profileMetrics({ requests: 12, closed: 2, minSample: SELLER_DISCOVERY_MIN_SAMPLE, available: false }, now).state).toBe("UNAVAILABLE");
        const publicMetrics = profileMetrics({ requests: SELLER_DISCOVERY_MIN_SAMPLE, closed: 0, minSample: SELLER_DISCOVERY_MIN_SAMPLE }, now);
        expect(publicMetrics).toMatchObject({ state: "AVAILABLE", closed: 0, conversion: { numerator: 0, denominator: SELLER_DISCOVERY_MIN_SAMPLE } });
        expect(publicMetrics.windowEnd.getTime() - publicMetrics.windowStart.getTime()).toBe(90 * 86400000);
    });
    it("aceita cursores canônicos de acordo com o formato da consulta", () => {
        const cursor = encodeMarketCursor("São Paulo", "identifier");
        expect(readMarketCursor(cursor, 2)).toEqual(["São Paulo", "identifier"]);
        expect(() => readMarketCursor(cursor, 1)).toThrow("Cursor inválido.");
    });

    it("calcula o resumo no recorte completo do vendedor sem aplicar o cursor", async () => {
        const findMany = vi.fn()
            .mockResolvedValueOnce([{ id: "after", name: "Casa Beta", slogan: "Espaço central", proposalPrimaryColor: "#111315", sellerRecruitment: { eventTypes: "Casamento" } }])
            .mockResolvedValueOnce([{ id: "before" }]);
        const count = vi.fn().mockResolvedValue(3);
        const applications = vi.fn().mockResolvedValue([
            { venueId: "before", _count: { _all: 1 } }, { venueId: "outside", _count: { _all: 2 } },
        ]);
        const tx = { venue: { findMany, count, groupBy: vi.fn().mockResolvedValue([
            { city: " Curitiba ", state: "pr" }, { city: "curitiba", state: "PR" }, { city: "Curitiba", state: "SP" }, { city: " ", state: "SP" },
        ]) }, sellerApplication: { groupBy: applications } };
        const db = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
        const page = await discoverVenues(db as never, { limit: 2, cursor: encodeMarketCursor("Casa Alfa", "before"), eventType: "Casamento", guests: 100 }, "seller-1");
        const where = { maxGuest: { gte: 100 }, sellerRecruitment: { is: { acceptingApplications: true, eventTypes: { contains: "Casamento" } } } };
        expect(page).toMatchObject({ items: [{ slogan: "Espaço central", proposalPrimaryColor: "#111315", eventTypes: "Casamento" }], nextCursor: null,
            summary: { matchedSpaces: 3, matchedCities: 2, openApplications: 1 } });
        expect(count).toHaveBeenCalledWith({ where });
        expect(tx.venue.groupBy).toHaveBeenCalledWith({ by: ["city", "state"], where });
        expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { ...where, OR: [
            { name: { gt: "Casa Alfa" } }, { name: "Casa Alfa", id: { gt: "before" } },
        ] } }));
        expect(findMany).toHaveBeenNthCalledWith(2, { where: { ...where, id: { in: ["before", "outside"] } }, select: { id: true } });
        expect(applications).toHaveBeenCalledWith(expect.objectContaining({ where: {
            sellerAccountId: "seller-1", status: { in: ["PENDING_RESPONSE", "COUNTERED"] },
        } }));
    });
});

const sellerFlagEnv = [
    "SELLER_ACCOUNT_ENABLED", "SELLER_MARKETPLACE_ENABLED", "SELLER_REACTIVATION_ENABLED",
    "SELLER_DISCOVERY_MIN_SAMPLE", "SELLER_PILOT_ACCOUNT_IDS", "SELLER_PILOT_VENUE_IDS",
] as const;
const originalSellerEnv = Object.fromEntries(["NODE_ENV", ...sellerFlagEnv].map((key) => [key, process.env[key]]));

function applySellerEnv(present: boolean) {
    process.env.NODE_ENV = "production";
    for (const key of sellerFlagEnv) {
        if (!present) delete process.env[key];
    }
    if (!present) return;
    process.env.SELLER_ACCOUNT_ENABLED = "false";
    process.env.SELLER_MARKETPLACE_ENABLED = "false";
    process.env.SELLER_REACTIVATION_ENABLED = "false";
    process.env.SELLER_DISCOVERY_MIN_SAMPLE = "";
    process.env.SELLER_PILOT_ACCOUNT_IDS = "only-one";
    process.env.SELLER_PILOT_VENUE_IDS = "only-venue";
}

describe("marketplace sem interruptor de ambiente", () => {
    afterEach(() => {
        for (const [key, value] of Object.entries(originalSellerEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });

    it("mantém conta e descoberta com variáveis ausentes ou antigas", () => {
        for (const present of [false, true]) {
            applySellerEnv(present);
            expect(sellerFeatures()).toEqual({ account: true, discovery: true });
            expect(sellerAccountCapabilities("fora-da-lista")).toEqual({ account: true, discovery: true });
        }
    });

    it("não devolve FEATURE_DISABLED em /seller-account/me nem na busca", async () => {
        const session = {
            revokedAt: null as Date | null,
            expiresAt: new Date(Date.now() + 60_000),
            account: { id: "seller-1", displayName: "Ana", suspendedAt: null as Date | null },
        };
        const publication = { acceptingApplications: true, shareMetrics: false, rentalRange: null, eventTypes: null };
        const findPartnership = vi.fn().mockResolvedValue({ id: "partnership-1" });
        const tx = { venue: { findMany: async () => [], count: async () => 0, groupBy: async () => [] }, sellerApplication: { groupBy: async () => [] } };
        const db = {
            sellerAccountSession: { findUnique: async () => session },
            venue: { findFirst: async () => ({ id: "venue-1", name: "Casa", sellerRecruitment: publication, images: [] }) },
            venueSellerRecruitment: { findUnique: async () => publication },
            partnership: { findFirst: findPartnership },
            $transaction: (run: (client: typeof tx) => unknown) => run(tx),
        };
        const app = express();
        app.use("/seller-account", express.json(), sellerAccountRoutes(db as never));
        const server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const read = async (path: string, token?: string) => {
            const response = await fetch(`${endpoint}${path}`, { headers: token ? { "x-seller-session": token } : {} });
            const text = await response.text();
            return { status: response.status, body: text ? JSON.parse(text) as { code?: string } : null };
        };
        try {
            for (const present of [false, true]) {
                applySellerEnv(present);
                const me = await read("/seller-account/me", "sessao-valida");
                const search = await read("/seller-account/discovery", "sessao-valida");
                expect(me.status).toBe(200);
                expect(me.body).toMatchObject({ capabilities: { account: true, discovery: true } });
                expect(me.body?.code).not.toBe("FEATURE_DISABLED");
                expect(search.status).toBe(200);
                expect(search.body).toEqual({ items: [], nextCursor: null, summary: { matchedSpaces: 0, matchedCities: 0, openApplications: 0 } });
                expect(search.body?.code).not.toBe("FEATURE_DISABLED");
            }
            const detail = await read("/seller-account/discovery/venue-1", "sessao-valida");
            expect(detail.status).toBe(200);
            expect(detail.body).toMatchObject({ hasActivePartnership: true });
            expect(detail.body).not.toHaveProperty("partnershipId");
            expect(findPartnership).toHaveBeenCalledWith({ where: {
                venueId: "venue-1", sellerAccountId: "seller-1", sellerManaged: true, enabled: true, revokedAt: null,
            }, select: { id: true } });
            findPartnership.mockResolvedValueOnce(null);
            expect((await read("/seller-account/discovery/venue-1", "sessao-valida")).body).toMatchObject({ hasActivePartnership: false });
            session.account.suspendedAt = new Date();
            expect((await read("/seller-account/me", "sessao-valida")).status).toBe(401);
            session.account.suspendedAt = null;
            session.revokedAt = new Date();
            expect((await read("/seller-account/me", "sessao-valida")).status).toBe(401);
            const anonymous = await read("/seller-account/discovery");
            expect(anonymous.status).toBe(401);
            expect(anonymous.body?.code).not.toBe("FEATURE_DISABLED");
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("reativa ficha inativa sem variável e recusa revogação de auditoria", async () => {
        applySellerEnv(true);
        const partnership = { id: "p1", version: 3, sellerManaged: true, enabled: false, revokedAt: null as Date | null };
        const db = (action: string | null) => ({
            partnership: { findUnique: async () => partnership },
            partnerAudit: { findFirst: async () => action ? { action } : null },
        });
        await expect(sellerReactivationCandidate(db(null) as never, "venue", "seller")).resolves.toEqual({ partnershipId: "p1", version: 3 });
        partnership.revokedAt = new Date("2026-12-01T00:00:00Z");
        await expect(sellerReactivationCandidate(db("REVOKE_SELLER") as never, "venue", "seller")).resolves.toBeNull();
        await expect(sellerReactivationCandidate(db("UPDATE_SELLER") as never, "venue", "seller")).resolves.toEqual({ partnershipId: "p1", version: 3 });
    });
});
