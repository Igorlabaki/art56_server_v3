import { createServer } from "http";
import { readFileSync } from "fs";
import { AddressInfo } from "net";
import { resolve } from "path";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { partnerRoutes } from "../router/partners";
import { partnerAccess, partnerOriginAccess, sellerAccess } from "./partnerAccess";
import {
    applyAutomaticPartnerGrants,
    grantPartnerPermission,
    minimizePartnerAudit,
    PARTNER_DENIED,
} from "../functions/partner-permissions";

function response() {
    const res = {
        statusCode: 0,
        body: undefined as unknown,
        status: vi.fn((code: number) => {
            res.statusCode = code;
            return res;
        }),
        json: vi.fn((body: unknown) => {
            res.body = body;
            return res;
        }),
    };
    return res;
}

function restoreEnv(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

function dbFor(grants: Record<string, string>) {
    const lookups: string[] = [];
    return {
        lookups,
        venue: {
            findUnique: async () => ({ organizationId: "org-1" }),
        },
        userVenuePermission: {
            findFirst: async ({ where }: { where: { venueId: string } }) => {
                lookups.push(where.venueId);
                const permissions = grants[where.venueId];
                return permissions ? { permissions } : null;
            },
        },
    };
}

describe("autorização de parceria por espaço", () => {
    const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
    const previousWrites = process.env.PARTNER_WRITES_ENABLED;
    const previousSellerVenues = process.env.SELLER_ENABLED_VENUES;

    afterEach(() => {
        restoreEnv("PARTNER_ACCESS_ENABLED", previousAccess);
        restoreEnv("PARTNER_WRITES_ENABLED", previousWrites);
        restoreEnv("SELLER_ENABLED_VENUES", previousSellerVenues);
    });

    it("cadastro e baixa de vendedor dependem só da permissão", async () => {
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        delete process.env.SELLER_ENABLED_VENUES;
        const db = dbFor({
            A: "VIEW_SELLER_COMMISSIONS,MANAGE_VENUE_SELLERS",
            B: "PAY_SELLER_COMMISSION",
        }) as never;
        const request = (venueId: string, userId?: string) => ({
            params: { venueId },
            user: userId ? { id: userId } : undefined,
        } as never);
        const next = vi.fn();
        await sellerAccess("ledger", { db })(request("A", "user-1"), response() as never, next);
        expect(next).toHaveBeenCalledOnce();
        const noPayment = response();
        await sellerAccess("pay", { db, mutation: true })(request("A", "user-1"), noPayment as never, next);
        expect(noPayment.statusCode).toBe(403);
        expect(noPayment.body).toEqual({ message: PARTNER_DENIED });
        const paid = response();
        await sellerAccess("pay", { db, mutation: true })(request("B", "user-1"), paid as never, next);
        expect(next).toHaveBeenCalledTimes(2);
        const created = response();
        await sellerAccess("manage", { db, mutation: true })(request("A", "user-1"), created as never, next);
        expect(next).toHaveBeenCalledTimes(3);
        const anonymous = response();
        await sellerAccess("manage", { db, mutation: true })(request("A"), anonymous as never, vi.fn());
        expect(anonymous.statusCode).toBe(401);
        const missing = response();
        await sellerAccess("manage", { db, mutation: true })(request("C", "user-1"), missing as never, vi.fn());
        expect(missing.statusCode).toBe(403);
    });

    it("C24: anônimo recebe 401 e o mesmo 403 não revela a outra casa", async () => {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        process.env.PARTNER_WRITES_ENABLED = "true";
        const app = express();
        app.use("/venues/:venueId/partners", partnerRoutes);
        const server = createServer(app);
        await new Promise<void>((resolveListen) => server.listen(0, resolveListen));
        const port = (server.address() as AddressInfo).port;
        const anonymous = await fetch(`http://127.0.0.1:${port}/venues/B/partners/access-probe/payout`, {
            method: "POST",
        });
        server.close();
        expect(anonymous.status).toBe(401);

        const crossDb = dbFor({ A: "MANAGE_PARTNERS,PAY_PARTNER_COMMISSION" });
        const consultDb = dbFor({ B: "VIEW_PARTNER_ORIGIN" });
        const cross = response();
        const consult = response();
        const next = vi.fn();
        await partnerAccess("pay", crossDb as never)(
            { params: { venueId: "B" }, body: { venueId: "A" }, user: { id: "user-1" } } as never,
            cross as never,
            next,
        );
        await partnerAccess("pay", consultDb as never)(
            { params: { venueId: "B" }, user: { id: "user-1" } } as never,
            consult as never,
            next,
        );
        expect(cross.statusCode).toBe(403);
        expect(consult.statusCode).toBe(403);
        expect(cross.body).toEqual({ message: PARTNER_DENIED });
        expect(consult.body).toEqual(cross.body);
        expect(JSON.stringify(cross.body)).not.toContain("\"B\"");
        expect(crossDb.lookups).toEqual(["B"]);
        expect(consultDb.lookups).toEqual(["B"]);
        expect(next).not.toHaveBeenCalled();

        const allowed = response();
        const nextAllowed = vi.fn();
        await partnerAccess("pay", dbFor({ B: "PAY_PARTNER_COMMISSION" }) as never)(
            { params: { venueId: "B" }, user: { id: "user-1" } } as never,
            allowed as never,
            nextAllowed,
        );
        expect(nextAllowed).toHaveBeenCalledOnce();
    });

    it("repetir a concessão mantém o resultado e não herda papel antigo", () => {
        const once = grantPartnerPermission("VIEW_VENUE_INFO", "MANAGE_PARTNERS");
        const twice = grantPartnerPermission(once, "MANAGE_PARTNERS");
        expect(twice).toBe(once);
        expect(twice.split(",").filter((item) => item === "MANAGE_PARTNERS")).toHaveLength(1);

        const legacy = "EDIT_VENUE_CONTACTS,FIN_PAY,VIEW_PROPOSAL_INFO";
        expect(applyAutomaticPartnerGrants(legacy)).toBe(legacy);
        expect(applyAutomaticPartnerGrants(applyAutomaticPartnerGrants(legacy))).toBe(legacy);

        const sql = readFileSync(
            resolve(__dirname, "../../prisma/migrations/20261209180100_partner_permissions_noop/migration.sql"),
            "utf8",
        );
        expect(sql).toMatch(/WHERE 1 = 0/);
        expect(sql).not.toMatch(/MANAGE_PARTNERS|VIEW_PARTNER_ORIGIN|PAY_PARTNER_COMMISSION/);
        const creator = readFileSync(
            resolve(__dirname, "../repositories/in-prisma/venue-in-prisma-repository.ts"),
            "utf8",
        );
        expect(creator).not.toMatch(/MANAGE_PARTNERS|VIEW_PARTNER_ORIGIN|PAY_PARTNER_COMMISSION|CORRECT_PARTNER_COMMISSION/);
    });

    it("chave desligada nega mesmo quem tem o direito", async () => {
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        const denied = response();
        const next = vi.fn();
        await partnerAccess("pay", dbFor({ B: "PAY_PARTNER_COMMISSION" }) as never)(
            { params: { venueId: "B" }, user: { id: "user-1" } } as never,
            denied as never,
            next,
        );
        expect(denied.statusCode).toBe(403);
        expect(denied.body).toEqual({ message: PARTNER_DENIED });
        expect(next).not.toHaveBeenCalled();
    });

    it("ver propostas ou gerir parceiros nao libera a origem; a taxa exige a baixa", async () => {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        const originOnly = dbFor({ A: "VIEW_PARTNER_ORIGIN" });
        const financial = dbFor({ A: "VIEW_PARTNER_ORIGIN,PAY_PARTNER_COMMISSION" });
        const manage = dbFor({ A: "MANAGE_PARTNERS" });
        expect(await partnerOriginAccess("user-1", "A", originOnly as never)).toEqual({
            includeOrigin: true,
            includeRate: false,
        });
        expect(await partnerOriginAccess("user-1", "A", financial as never)).toEqual({
            includeOrigin: true,
            includeRate: true,
        });
        expect(await partnerOriginAccess("user-1", "A", manage as never)).toEqual({
            includeOrigin: false,
            includeRate: false,
        });
        expect(await partnerOriginAccess("user-1", "B", originOnly as never)).toEqual({
            includeOrigin: false,
            includeRate: false,
        });
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        delete process.env.SELLER_ENABLED_VENUES;
        expect(await partnerOriginAccess("user-1", "A", financial as never)).toEqual({
            includeOrigin: false,
            includeRate: false,
        });
        const sellerOrigin = dbFor({ A: "VIEW_SELLER_ORIGIN,VIEW_SELLER_COMMISSIONS" });
        expect(await partnerOriginAccess("user-1", "A", sellerOrigin as never)).toEqual({
            includeOrigin: true,
            includeRate: true,
        });
    });

    it("auditoria descarta segredo e corpo", () => {
        expect(minimizePartnerAudit({
            action: "pay",
            reason: "acerto",
            token: "segredo",
            body: { email: "a@b.c" },
            nested: { secretHash: "x", requestId: "r1" },
        })).toEqual({
            action: "pay",
            reason: "acerto",
            nested: { requestId: "r1" },
        });
    });
});
