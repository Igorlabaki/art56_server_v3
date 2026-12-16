import { createServer } from "http";
import { AddressInfo } from "net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { partnerDigestEquals, partnerTokenDigest } from "../../functions/partner-credential";
import { sellerAuthRoutes } from "../../router/seller-auth";
import { opaqueRef } from "../partners/portal";
import { SellerAuthStore, SellerSessionRow } from "./seller-auth";
import { pageSellerCommissions, SellerCommissionSource } from "./seller-commissions";

const scope = { partnershipId: "seller-1", venueId: "venue-1" };

function cycle(partial: Partial<SellerCommissionSource["cycles"][number]> & Pick<SellerCommissionSource["cycles"][number], "status" | "closedAt">): SellerCommissionSource["cycles"][number] {
    return {
        cycle: 1,
        endedAt: null,
        dueCents: 1000n,
        rateBps: 1200,
        movements: [],
        ...partial,
    };
}

function source(referralId: string, cycles: SellerCommissionSource["cycles"], event = "Filmagem"): SellerCommissionSource {
    return { referralId, event, cycles };
}

describe("comissões aprovadas do vendedor", () => {
    const due = (id: string, closedAt: string, movements: SellerCommissionSource["cycles"][number]["movements"] = []) =>
        source(id, [cycle({ status: "DUE", closedAt: new Date(closedAt), movements })]);

    it("fica só com o ciclo atual a receber ou pago e ignora o anterior em revisão", () => {
        const page = pageSellerCommissions(scope, [
            source("aberto", []),
            source("revisao", [
                cycle({ status: "DUE", cycle: 1, endedAt: new Date("2026-11-01T15:00:00.000Z"), closedAt: new Date("2026-11-01T15:00:00.000Z") }),
                cycle({ status: "REVIEW", cycle: 2, closedAt: new Date("2026-12-01T15:00:00.000Z") }),
            ]),
            source("zerada", [cycle({ status: "ZERO", closedAt: new Date("2026-12-02T15:00:00.000Z"), dueCents: 0n })]),
            source("cancelada", [cycle({ status: "VOID", closedAt: new Date("2026-12-03T15:00:00.000Z") })]),
            due("parcial", "2026-12-10T15:00:00.000Z", [{ kind: "PAY", amountCents: 400n }]),
            source("paga", [cycle({ status: "PAID", closedAt: new Date("2026-12-15T15:00:00.000Z"), movements: [{ kind: "PAY", amountCents: 1000n }] })]),
        ], { limit: 20 });

        expect(page.items.map((item) => [item.ref, item.status, item.amount, item.pendingAmount, item.closedDate])).toEqual([
            [opaqueRef("paga"), "PAID", "1000", "0", "2026-12-15"],
            [opaqueRef("parcial"), "DUE", "1000", "600", "2026-12-10"],
        ]);
        expect(page.items.every((item) => item.event === "Filmagem" && item.rateBps === 1200)).toBe(true);
        expect(page.nextCursor).toBeNull();
    });

    it("pagina só os elegíveis, mesmo com outros estados no meio, e recusa cursor de outro vínculo", () => {
        const rows = [
            due("novo", "2026-12-20T15:00:00.000Z"),
            source("revisao", [cycle({ status: "REVIEW", closedAt: new Date("2026-12-18T15:00:00.000Z") })]),
            due("meio", "2026-12-12T15:00:00.000Z"),
            due("antigo", "2026-12-01T15:00:00.000Z"),
        ];
        const first = pageSellerCommissions(scope, rows, { limit: 1 });
        expect(first.items.map((item) => item.ref)).toEqual([opaqueRef("novo")]);
        const second = pageSellerCommissions(scope, rows, { limit: 1, cursor: first.nextCursor ?? "" });
        expect(second.items.map((item) => item.ref)).toEqual([opaqueRef("meio")]);
        const third = pageSellerCommissions(scope, rows, { limit: 1, cursor: second.nextCursor ?? "" });
        expect(third.items.map((item) => item.ref)).toEqual([opaqueRef("antigo")]);
        expect(third.nextCursor).toBeNull();
        expect(() => pageSellerCommissions({ ...scope, venueId: "outra" }, rows, { cursor: first.nextCursor ?? "" })).toThrow("Paginação inválida.");
        expect(() => pageSellerCommissions(scope, rows, { cursor: "cursor-invalido" })).toThrow("Paginação inválida.");
    });
});

describe("GET /seller-auth/commissions", () => {
    const servers: Array<{ close: () => Promise<void> }> = [];
    afterEach(async () => {
        await Promise.all(servers.splice(0).map((server) => server.close()));
    });

    function store(session = "token"): SellerAuthStore {
        const digest = partnerTokenDigest(session);
        const panel: SellerSessionRow = {
            kind: "PANEL", venueId: scope.venueId, partnershipId: scope.partnershipId,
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
        };
    }

    async function listen(loader: Parameters<typeof sellerAuthRoutes>[5]) {
        const app = express();
        app.use("/seller-auth", sellerAuthRoutes(store(), undefined, undefined, undefined, undefined, loader));
        const server = createServer(app);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as AddressInfo).port;
        servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) });
        return `http://127.0.0.1:${port}/seller-auth/commissions`;
    }

    it("exige a sessão do espaço e devolve a página do vínculo", async () => {
        const url = await listen(async (requested) => pageSellerCommissions(requested, [
            source("paga", [cycle({ status: "PAID", closedAt: new Date("2026-12-15T15:00:00.000Z") })]),
        ], { limit: 20 }));
        const denied = await fetch(url);
        expect(denied.status).toBe(401);
        const response = await fetch(url, { headers: { "x-seller-session": "token" } });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");
        const body = await response.json() as { items: Array<{ ref: string; status: string }> };
        expect(body.items).toEqual([{ ref: opaqueRef("paga"), event: "Filmagem", closedDate: "2026-12-15", rateBps: 1200, amount: "1000", pendingAmount: "0", status: "PAID" }]);
    });
});
