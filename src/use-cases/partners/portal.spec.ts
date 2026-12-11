import { createServer } from "http";
import { readFileSync } from "fs";
import { AddressInfo } from "net";
import { resolve } from "path";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOriginLimiter } from "../../functions/public-surface-limit";
import { partnerDigestEquals, partnerTokenDigest } from "../../functions/partner-credential";
import { partnerOperationAllowed } from "../../functions/partner-permissions";
import { partnerPortalRoutes } from "../../router/partner-portal";
import {
    openFixedPortal,
    openPortalSession,
    PORTAL_DENIED,
    PORTAL_PLATFORM_HOST,
    PORTAL_DISABLED,
    PortalIdentity,
    PortalOrder,
    PortalStore,
    previewPortal,
    readPortal,
} from "./portal";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const LIVE_UNTIL = "2027-03-09T12:00:00.000Z";
const POISON_PHONE = "11988887777";
const POISON_NAME = "Cliente Secreto";
const POISON_DOC = "12345678901";
const PROPOSAL_ID = "11111111-1111-4111-8111-111111111111";

type Row = PortalIdentity & { venueKey: string; secretHash: Buffer };

class MemoryPortal implements PortalStore {
    rows: Row[] = [];
    sessions: Array<{ digest: Buffer; version: number; expiresAt: string; revokedAt: string | null; partnershipId: string }> = [];
    orders = new Map<string, PortalOrder[]>();
    grants = new Map<string, string>();
    inserts = 0;

    async findByContact(venueKey: string, contactId: string) {
        return this.rows.find((item) => item.venueKey === venueKey && item.contactId === contactId) ?? null;
    }

    async findBySecret(venueKey: string, host: string, secretHash: Buffer) {
        const row = this.rows.find((item) => item.venueKey === venueKey
            && (host === "localhost" || item.hosts.includes(host))
            && partnerDigestEquals(item.secretHash, secretHash));
        return row ?? null;
    }

    async findBySession(digest: Buffer) {
        const session = this.sessions.find((item) => partnerDigestEquals(item.digest, digest));
        if (!session) return null;
        const identity = this.rows.find((item) => item.partnershipId === session.partnershipId);
        if (!identity) return null;
        return { identity, version: session.version, expiresAt: session.expiresAt, revokedAt: session.revokedAt };
    }

    async insertSession(input: { venueId: string; partnershipId: string; digest: Buffer; version: number; expiresAt: string }) {
        this.inserts += 1;
        this.sessions.push({ ...input, revokedAt: null });
    }

    async listOrders(partnershipId: string) {
        return this.orders.get(partnershipId) ?? [];
    }

    async preview(userId: string, venueId: string, contactId: string) {
        const identity = this.rows.find((item) => item.venueId === venueId && item.contactId === contactId);
        if (!identity) return null;
        const csv = this.grants.get(`${userId}:${venueId}`) ?? "";
        return {
            identity,
            allowed: partnerOperationAllowed(csv, "manage") && partnerOperationAllowed(csv, "ledger"),
        };
    }
}

function row(partial: Partial<Row> & { partnershipId: string; venueKey: string; secret: string }): Row {
    const { secret, ...rest } = partial;
    return {
        venueId: "venue-a",
        venueName: "Casa",
        hosts: ["casa.example"],
        contactId: "contact-a",
        enabled: true,
        revoked: false,
        accessVersion: 3,
        secretExpiresAt: LIVE_UNTIL,
        hasSecret: true,
        rateBps: 1000,
        publicCode: "codigo-publico",
        profileName: "Marina",
        profileRole: "Cerimonialista",
        profileCategory: "CERIMONIAL",
        secretHash: partnerTokenDigest(secret),
        ...rest,
        partnershipId: partial.partnershipId,
        venueKey: partial.venueKey,
    };
}

function order(index: number, status: PortalOrder["status"]): PortalOrder {
    const due = status === "REVIEW" ? 100n : 200n;
    return Object.assign(new OrderLeak(), {
        referralId: `referral-${index}-${PROPOSAL_ID}`,
        event: "WEDDING",
        date: new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10),
        closed: true,
        rateBps: 500,
        basisCents: 1000n,
        dueCents: due,
        status,
        generatedCents: due,
        voidCents: 0n,
        paidCents: 0n,
        pendingCents: status === "DUE" ? due : 0n,
        reviewCents: status === "REVIEW" ? due : 0n,
    });
}

class OrderLeak {
    completeClientName = POISON_NAME;
    whatsapp = POISON_PHONE;
    cpf = POISON_DOC;
    proposalId = PROPOSAL_ID;
}

function keysOf(value: unknown, found: string[] = []): string[] {
    if (Array.isArray(value)) {
        value.forEach((item) => keysOf(item, found));
        return found;
    }
    if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            found.push(key);
            keysOf(item, found);
        }
    }
    return found;
}

function assertPrivate(value: unknown) {
    const json = JSON.stringify(value);
    expect(json).not.toContain(POISON_PHONE);
    expect(json).not.toContain(POISON_NAME);
    expect(json).not.toContain(POISON_DOC);
    expect(json).not.toContain(PROPOSAL_ID);
    expect(json).not.toContain("referral-");
    const keys = keysOf(value);
    for (const key of ["completeClientName", "whatsapp", "cpf", "cnpj", "proposalId", "commissionId", "partnershipId", "contactId", "actorId", "secret"]) {
        expect(keys).not.toContain(key);
    }
}

describe("portal do parceiro", () => {
    const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
    const previousWrites = process.env.PARTNER_WRITES_ENABLED;
    const previousSellerVenues = process.env.SELLER_ENABLED_VENUES;

    afterEach(() => {
        if (previousAccess === undefined) delete process.env.PARTNER_ACCESS_ENABLED;
        else process.env.PARTNER_ACCESS_ENABLED = previousAccess;
        if (previousWrites === undefined) delete process.env.PARTNER_WRITES_ENABLED;
        else process.env.PARTNER_WRITES_ENABLED = previousWrites;
        if (previousSellerVenues === undefined) delete process.env.SELLER_ENABLED_VENUES;
        else process.env.SELLER_ENABLED_VENUES = previousSellerVenues;
        vi.restoreAllMocks();
    });

    function boot() {
        process.env.PARTNER_ACCESS_ENABLED = "true";
        delete process.env.PARTNER_WRITES_ENABLED;
        const store = new MemoryPortal();
        const limiter = createOriginLimiter(20, 60_000);
        store.rows.push(row({ partnershipId: "partner-a", venueKey: "Casa", secret: "segredo-valido" }));
        return { store, limiter };
    }

    async function open(store: MemoryPortal, secret = "segredo-valido", host = "casa.example") {
        return openPortalSession(store, {
            secret,
            venueKey: "Casa",
            host,
            ip: "203.0.113.8",
        }, createOriginLimiter(20, 60_000), NOW);
    }

    it("porta do vendedor independente exige segredo e sessão vigente, sem flag de casa", async () => {
        const { store, limiter } = boot();
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        delete process.env.SELLER_ENABLED_VENUES;
        const seller = store.rows[0];
        seller.sellerManaged = true;
        seller.contactId = null;
        seller.profileName = "Pessoa independente";
        const input = { venueKey: "Casa", host: "casa.example", ip: "203.0.113.9", requireSeller: true };
        await expect(openPortalSession(store, { ...input, secret: seller.publicCode }, limiter, NOW)).rejects.toMatchObject({ status: 401 });
        const opened = await openPortalSession(store, { ...input, secret: "segredo-valido" }, limiter, NOW);
        const projection = await readPortal(store, { session: opened.session, origin: "https://casa.example", requireSeller: true }, NOW);
        expect(projection.profile.name).toBe("Pessoa independente");
        expect(projection).not.toHaveProperty("contactId");
        seller.accessVersion += 1;
        await expect(readPortal(store, { session: opened.session, requireSeller: true }, NOW)).rejects.toMatchObject({ status: 401 });
        seller.contactId = "contact-a";
        await expect(openFixedPortal(store, { venueKey: "Casa", contactId: "contact-a", ip: input.ip }, limiter)).rejects.toMatchObject({ status: 404 });
    });

    it("C25: código público, sessão vencida, domínio alheio e cursor de outra conta falham igual", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const { store } = boot();
        store.rows.push(row({
            partnershipId: "partner-b",
            venueKey: "Casa",
            secret: "segredo-b",
            contactId: "contact-b",
            venueId: "venue-a",
            publicCode: "outro-codigo",
        }));
        store.orders.set("partner-a", [order(0, "DUE"), order(1, "DUE")]);
        store.orders.set("partner-b", [order(3, "DUE"), order(4, "REVIEW")]);

        const publicCode = openPortalSession(store, {
            secret: "codigo-publico",
            venueKey: "Casa",
            host: "casa.example",
            ip: "203.0.113.9",
        }, createOriginLimiter(20, 60_000), NOW);
        const foreignHost = openPortalSession(store, {
            secret: "segredo-valido",
            venueKey: "Casa",
            host: "outra.example",
            ip: "203.0.113.10",
        }, createOriginLimiter(20, 60_000), NOW);
        const revoked = store.rows[0];
        revoked.revoked = true;
        const revokedSecret = await openPortalSession(store, {
            secret: "segredo-valido",
            venueKey: "Casa",
            host: "casa.example",
            ip: "203.0.113.11",
        }, createOriginLimiter(20, 60_000), NOW).catch((error) => error);
        revoked.revoked = false;

        const failures = await Promise.all([
            publicCode.catch((error) => error),
            foreignHost.catch((error) => error),
        ]);
        failures.push(revokedSecret);
        expect(failures.map((error) => error.message)).toEqual([PORTAL_DENIED, PORTAL_DENIED, PORTAL_DENIED]);
        expect(failures.map((error) => error.status)).toEqual([401, 401, 401]);
        expect(JSON.stringify(failures)).not.toContain("segredo-valido");
        expect(JSON.stringify(failures)).not.toContain(POISON_NAME);

        const issued = await open(store);
        expect(Object.keys(issued).sort()).toEqual(["expiresAt", "session"]);
        const expired = await readPortal(store, { session: issued.session }, new Date("2026-12-09T12:16:00.000Z"))
            .catch((error) => error);
        expect(expired).toMatchObject({ status: 401, message: PORTAL_DENIED });

        const fresh = await open(store);
        const first = await readPortal(store, { session: fresh.session, limit: 1 }, NOW);
        store.rows[0].accessVersion += 1;
        const rotated = await readPortal(store, { session: fresh.session, cursor: first.nextCursor ?? undefined }, NOW)
            .catch((error) => error);
        expect(rotated).toMatchObject({ status: 401, message: PORTAL_DENIED });

        store.rows[0].accessVersion -= 1;
        const again = await open(store);
        const own = await readPortal(store, { session: again.session, limit: 1 }, NOW);
        const other = await open(store, "segredo-b");
        const crossed = await readPortal(store, { session: other.session, cursor: own.nextCursor ?? undefined }, NOW)
            .catch((error) => error);
        expect(crossed).toMatchObject({ status: 401, message: PORTAL_DENIED });
        expect(crossed.message).toBe(failures[0].message);

        const substituted = await readPortal(store, { session: again.session, partnerId: "partner-b" }, NOW)
            .catch((error) => error);
        expect(substituted).toMatchObject({ status: 401, message: PORTAL_DENIED });
        expect(log).not.toHaveBeenCalled();
        expect(errorLog).not.toHaveBeenCalled();
    });

    it("C27: vazio explícito, páginas estáveis, totais globais e revisão separada", async () => {
        const { store } = boot();
        const issued = await open(store);
        const empty = await readPortal(store, { session: issued.session }, NOW);
        expect(empty.items).toEqual([]);
        expect(empty.nextCursor).toBeNull();
        expect(empty.summary).toEqual({
            requests: 0,
            closed: 0,
            generated: "0",
            void: "0",
            paid: "0",
            pending: "0",
            review: "0",
        });

        const orders = Array.from({ length: 51 }, (_, index) => order(index, index < 3 ? "REVIEW" : "DUE"));
        store.orders.set("partner-a", orders);
        const page = await readPortal(store, { session: issued.session, limit: 20 }, NOW);
        const rest = await readPortal(store, { session: issued.session, limit: 20, cursor: page.nextCursor ?? undefined }, NOW);
        expect(page.items).toHaveLength(20);
        expect(page.items.every((item) => item.status === "DUE")).toBe(true);
        expect(page.summary).toEqual(rest.summary);
        expect(page.summary.requests).toBe(51);
        expect(page.summary.review).toBe("300");
        expect(page.summary.pending).toBe("9600");
        expect(page.summary.generated).toBe("9900");
        expect(page.items.map((item) => item.ref)).not.toEqual(expect.arrayContaining(rest.items.map((item) => item.ref)));
        expect(page.rateBps).toBe(1000);
        expect(page.items[0].rateBps).toBe(500);
        assertPrivate(page);
        assertPrivate(rest);

        const seen = new Set<string>();
        let cursor: string | null = null;
        for (let index = 0; index < 4; index += 1) {
            const slice = await readPortal(store, { session: issued.session, limit: 20, cursor: cursor ?? undefined }, NOW);
            slice.items.forEach((item) => seen.add(item.ref));
            cursor = slice.nextCursor;
            if (!cursor) break;
        }
        expect(seen.size).toBe(51);
        expect(cursor).toBeNull();
    });

    it("prévia do gestor usa a mesma projeção e não emite sessão", async () => {
        const { store } = boot();
        store.orders.set("partner-a", [order(10, "DUE")]);
        store.grants.set("user-1:venue-a", "MANAGE_PARTNERS");
        await expect(previewPortal(store, { userId: "user-1", venueId: "venue-a", contactId: "contact-a" }))
            .rejects.toMatchObject({ status: 403 });
        store.grants.set("user-1:venue-a", "PAY_PARTNER_COMMISSION");
        await expect(previewPortal(store, { userId: "user-1", venueId: "venue-a", contactId: "contact-a" }))
            .rejects.toMatchObject({ status: 403 });
        store.grants.set("user-1:venue-a", "MANAGE_PARTNERS,PAY_PARTNER_COMMISSION");
        const before = store.inserts;
        const preview = await previewPortal(store, { userId: "user-1", venueId: "venue-a", contactId: "contact-a" });
        const issued = await open(store);
        const own = await readPortal(store, { session: issued.session }, NOW);
        expect(store.inserts).toBe(before + 1);
        expect(preview.summary).toEqual(own.summary);
        expect(preview.items).toEqual(own.items);
        expect(JSON.stringify(preview)).not.toContain(issued.session);
        assertPrivate(preview);
    });

    it("abuso devolve 429 e a rota pública não guarda cache", async () => {
        const { store } = boot();
        const limiter = createOriginLimiter(1, 60_000);
        const first = await openPortalSession(store, {
            secret: "codigo-publico",
            venueKey: "Casa",
            host: "casa.example",
            ip: "198.51.100.4",
        }, limiter, NOW).catch((error) => error);
        const second = await openPortalSession(store, {
            secret: "segredo-valido",
            venueKey: "Casa",
            host: "casa.example",
            ip: "198.51.100.4",
        }, limiter, NOW).catch((error) => error);
        expect(first).toMatchObject({ status: 401, message: PORTAL_DENIED });
        expect(second).toMatchObject({ status: 429, retryAfter: 60 });
        expect(JSON.stringify(second)).not.toContain("segredo-valido");

        const app = express();
        app.use(express.json());
        app.use("/partner-portal", partnerPortalRoutes(store, createOriginLimiter(5, 60_000)));
        const server = createServer(app);
        await new Promise<void>((listen) => server.listen(0, listen));
        const port = (server.address() as AddressInfo).port;
        const created = await fetch(`http://127.0.0.1:${port}/partner-portal/session`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ secret: "segredo-valido", venueKey: "Casa", host: "casa.example" }),
        });
        const body = await created.json() as { session: string };
        const denied = await fetch(`http://127.0.0.1:${port}/partner-portal/me?partnerId=partner-b`, {
            headers: { "x-partner-session": body.session },
        });
        server.close();
        expect(created.status).toBe(201);
        expect(created.headers.get("cache-control")).toBe("private, no-store");
        expect(denied.status).toBe(401);
        expect(await denied.json()).toMatchObject({ message: PORTAL_DENIED });
    });

    it("link fixo abre o ativo e responde igual quando desliga, erra o contato ou manda indicação", async () => {
        const { store } = boot();
        store.orders.set("partner-a", [order(0, "DUE")]);
        const limiter = createOriginLimiter(20, 60_000);
        const opened = await openFixedPortal(store, {
            venueKey: "Casa",
            contactId: "contact-a",
            ip: "203.0.113.40",
        }, limiter);
        expect(opened.profile.name).toBe("Marina");
        expect(opened.summary.pending).toBe("200");
        assertPrivate(opened);

        store.rows[0].enabled = false;
        const failures = await Promise.all([
            openFixedPortal(store, { venueKey: "Casa", contactId: "contact-a", ip: "203.0.113.41" }, limiter).catch((error) => error),
            openFixedPortal(store, { venueKey: "Outra", contactId: "contact-a", ip: "203.0.113.42" }, limiter).catch((error) => error),
            openFixedPortal(store, { venueKey: "Casa", contactId: "ninguém", ip: "203.0.113.43" }, limiter).catch((error) => error),
            openFixedPortal(store, { venueKey: "Casa", contactId: "codigo-publico", ip: "203.0.113.44" }, limiter).catch((error) => error),
            openFixedPortal(store, { venueKey: "Casa", ip: "203.0.113.45" }, limiter).catch((error) => error),
        ]);
        expect(failures.map((error) => error.message)).toEqual(Array(5).fill(PORTAL_DISABLED));
        expect(failures.map((error) => error.status)).toEqual([404, 404, 404, 404, 404]);
        expect(failures.map((error) => error.errorCode)).toEqual(Array(5).fill("DISABLED"));
        expect(JSON.stringify(failures)).not.toContain("200");
        expect(JSON.stringify(failures)).not.toContain(POISON_NAME);

        const router = readFileSync(resolve(__dirname, "../../router/partner-portal.ts"), "utf8");
        const openRoute = router.slice(router.indexOf('router.get("/open"'), router.indexOf('router.post("/session"'));
        expect(openRoute).not.toMatch(/secret|#k=|query\.k/);
    });

    it("o dashboard publicado abre a sessão do vendedor e outro vercel.app continua recusado", async () => {
        const previous = process.env.NODE_ENV;
        process.env.NODE_ENV = "production";
        delete process.env.PARTNER_ACCESS_ENABLED;
        try {
            const { store, limiter } = boot();
            const seller = store.rows[0];
            seller.sellerManaged = true;
            seller.contactId = null;
            seller.profileName = "Marina";
            seller.hosts = ["casa.example", PORTAL_PLATFORM_HOST];
            const opened = await openPortalSession(store, {
                secret: "segredo-valido",
                venueKey: "Casa",
                host: "event-hub-dashboard.vercel.app",
                origin: "https://event-hub-dashboard.vercel.app",
                ip: "203.0.113.50",
                requireSeller: true,
            }, limiter, NOW);
            const page = await readPortal(store, {
                session: opened.session,
                origin: "https://event-hub-dashboard.vercel.app/",
                requireSeller: true,
            }, NOW);
            expect(page.profile.name).toBe("Marina");
            expect(JSON.stringify(page)).not.toContain("segredo-valido");

            const refused = await Promise.all([
                openPortalSession(store, {
                    secret: "segredo-valido",
                    venueKey: "Casa",
                    host: "outro.vercel.app",
                    origin: "https://outro.vercel.app",
                    ip: "203.0.113.51",
                    requireSeller: true,
                }, createOriginLimiter(20, 60_000), NOW),
                openPortalSession(store, {
                    secret: "segredo-valido",
                    venueKey: "Casa",
                    host: "event-hub-dashboard.vercel.app.evil.com",
                    origin: "https://event-hub-dashboard.vercel.app",
                    ip: "203.0.113.52",
                    requireSeller: true,
                }, createOriginLimiter(20, 60_000), NOW),
                openPortalSession(store, {
                    secret: "segredo-valido",
                    venueKey: "Casa",
                    host: PORTAL_PLATFORM_HOST,
                    origin: "https://outro.example",
                    ip: "203.0.113.53",
                    requireSeller: true,
                }, createOriginLimiter(20, 60_000), NOW),
            ].map((attempt) => attempt.catch((error) => error)));
            expect(refused.map((error) => error.status)).toEqual([401, 401, 401]);
            expect(JSON.stringify(refused)).not.toContain("segredo-valido");
        } finally {
            if (previous === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = previous;
        }
    });

    it("localhost com porta abre fora de produção e produção recusa", async () => {
        const previous = process.env.NODE_ENV;
        process.env.NODE_ENV = "development";
        try {
            const { store } = boot();
            const opened = await openPortalSession(store, {
                secret: "segredo-valido",
                venueKey: "Casa",
                host: "localhost",
                origin: "http://localhost:8080",
                ip: "127.0.0.1",
            }, createOriginLimiter(20, 60_000), NOW);
            const page = await readPortal(store, { session: opened.session, origin: "http://localhost:8080" }, NOW);
            expect(page.venue.name).toBe("Casa");
            expect(page.publicCode).toBe("codigo-publico");

            await expect(openPortalSession(store, {
                secret: "segredo-valido",
                venueKey: "Casa",
                host: "localhost",
                origin: "https://outro.example",
                ip: "127.0.0.1",
            }, createOriginLimiter(20, 60_000), NOW)).rejects.toMatchObject({ status: 401, message: PORTAL_DENIED });

            process.env.NODE_ENV = "production";
            await expect(openPortalSession(store, {
                secret: "segredo-valido",
                venueKey: "Casa",
                host: "localhost",
                origin: "http://localhost:8080",
                ip: "127.0.0.1",
            }, createOriginLimiter(20, 60_000), NOW)).rejects.toMatchObject({ status: 401, message: PORTAL_DENIED });
        } finally {
            if (previous === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = previous;
        }
    });

    it("a leitura prisma não pede campos do cliente", () => {
        const portal = readFileSync(resolve(__dirname, "portal.ts"), "utf8");
        const store = readFileSync(resolve(__dirname, "../../repositories/in-prisma/partner-portal-in-prisma-repository.ts"), "utf8");
        expect(portal).not.toMatch(/console\.|completeClientName|whatsapp|cpf|cnpj/);
        expect(store).not.toMatch(/completeClientName|whatsapp|cpf|cnpj|\bemail\b|\brg\b/);
    });
});
