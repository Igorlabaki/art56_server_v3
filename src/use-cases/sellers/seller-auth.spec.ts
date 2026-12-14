import { readFileSync } from "fs";
import { resolve } from "path";
import express from "express";
import { createServer } from "http";
import { AddressInfo } from "net";
import { afterEach, describe, expect, it } from "vitest";
import { createOriginLimiter } from "../../functions/public-surface-limit";
import { partnerDigestEquals, partnerTokenDigest } from "../../functions/partner-credential";
import { PortalIdentity, PortalOrder, PortalStore, readManagedPortal } from "../partners/portal";
import { sellerAuthRoutes } from "../../router/seller-auth";
import { markSellerNoticesRead, type SellerNoticeRow } from "./seller-notice";
import { GoogleAccount, verifyGoogleIdToken } from "./google-id-token";
import {
    loginSellerWithGoogle,
    openSellerVenue,
    readSellerPortal,
    SellerAuthError,
    SellerCandidate,
    SellerLoginLog,
    SellerSessionRow,
} from "./seller-auth";

const NOW = new Date("2026-12-12T15:00:00.000Z");
const AUDIENCE = "client-id";

type Row = SellerCandidate & { email: string };

class MemoryAuth {
    rows: Row[] = [];
    sessions: Array<SellerSessionRow & { digest: Buffer }> = [];
    binds: string[] = [];
    active = true;

    async listCandidates(sub: string, email: string) {
        return this.rows.filter((row) => row.sellerGoogleId === sub || (!row.sellerGoogleId && row.email === email));
    }

    async bindGoogleId(partnershipId: string, sub: string) {
        const row = this.rows.find((item) => item.partnershipId === partnershipId);
        if (!row) return "other" as const;
        if (row.sellerGoogleId === sub) return "same" as const;
        if (row.sellerGoogleId) return "other" as const;
        if (this.binds.includes(`race:${partnershipId}`)) {
            row.sellerGoogleId = "other-sub";
            return "other" as const;
        }
        row.sellerGoogleId = sub;
        this.binds.push(partnershipId);
        return "bound" as const;
    }

    async insertSession(input: SellerSessionRow & { digest: Buffer }) {
        this.sessions.push({ ...input, revokedAt: null });
    }

    async findSession(digest: Buffer) {
        return this.sessions.find((item) => partnerDigestEquals(item.digest, digest)) ?? null;
    }

    async revokeSession(digest: Buffer, at: string) {
        const row = await this.findSession(digest);
        if (row && !row.revokedAt) row.revokedAt = at;
    }

    async stillActive(partnershipId: string, googleSub: string) {
        const row = this.rows.find((item) => item.partnershipId === partnershipId && item.sellerGoogleId === googleSub);
        if (!row || !this.active) return null;
        return { venueId: row.venueId, venueName: row.venueName };
    }

    async projection(partnershipId: string) {
        const row = this.rows.find((item) => item.partnershipId === partnershipId);
        if (!row || !this.active) return null;
        return {
            venue: { name: row.venueName, host: "" },
            profile: { name: "Marina", role: null, category: null },
            publicCode: "codigo",
            rateBps: 1000,
            summary: { requests: 1, closed: 0, generated: "0", void: "0", paid: "0", pending: "0", review: "0" },
            items: [],
            nextCursor: null,
        };
    }

    async ordersFor(partnershipId: string) {
        const row = this.rows.find((item) => item.partnershipId === partnershipId);
        if (!row || !this.active) return null;
        return [];
    }
}

function marina(partial: Partial<Row> = {}): Row {
    return {
        partnershipId: "seller-1",
        venueId: "venue-1",
        venueName: "Casa",
        sellerGoogleId: null,
        email: "marina@gmail.com",
        ...partial,
    };
}

function account(partial: Partial<GoogleAccount> = {}): GoogleAccount {
    return { sub: "sub-marina", email: "marina@gmail.com", emailVerified: true, ...partial };
}

function verifier(result: GoogleAccount | null) {
    const calls: string[] = [];
    return {
        calls,
        verify: async (credential: string) => {
            calls.push(credential);
            return result;
        },
    };
}

function logs() {
    const events: SellerLoginLog[] = [];
    return { events, log: (event: SellerLoginLog) => events.push(event) };
}

const limiter = () => createOriginLimiter(8, 60_000);

describe("login do vendedor com Google", () => {
    it("recusa token inválido ou e-mail não verificado com a mesma frase", async () => {
        const store = new MemoryAuth();
        store.rows.push(marina());
        const invalid = verifier(null);
        await expect(loginSellerWithGoogle(store, { credential: "ruim", audience: AUDIENCE, ip: "203.0.113.8" }, invalid.verify, limiter(), NOW)).rejects.toMatchObject({
            status: 401,
            message: "Não foi possível entrar com esta conta.",
        });
        const unverified = verifier(account({ emailVerified: false }));
        await expect(loginSellerWithGoogle(store, { credential: "sem-verificar", audience: AUDIENCE, ip: "203.0.113.9" }, unverified.verify, limiter(), NOW)).rejects.toMatchObject({
            status: 401,
            message: "Não foi possível entrar com esta conta.",
        });
        expect(store.binds).toEqual([]);
    });

    it("grava o sub no primeiro acesso e entra por ele no segundo", async () => {
        const store = new MemoryAuth();
        store.rows.push(marina());
        const first = verifier(account());
        const opened = await loginSellerWithGoogle(store, { credential: "token", audience: AUDIENCE, ip: "203.0.113.10" }, first.verify, limiter(), NOW);
        expect(store.rows[0].sellerGoogleId).toBe("sub-marina");
        expect(opened).toMatchObject({ venue: { venueId: "venue-1", venueName: "Casa" } });
        expect("session" in opened).toBe(true);
        const second = verifier(account());
        const again = await loginSellerWithGoogle(store, { credential: "token-2", audience: AUDIENCE, ip: "203.0.113.11" }, second.verify, limiter(), NOW);
        expect(store.binds).toEqual(["seller-1"]);
        expect("session" in again).toBe(true);
    });

    it("não deixa outro sub assumir o cadastro", async () => {
        const store = new MemoryAuth();
        store.rows.push(marina({ sellerGoogleId: "sub-marina" }));
        const other = verifier(account({ sub: "sub-outro", email: "marina@gmail.com" }));
        await expect(loginSellerWithGoogle(store, { credential: "outro", audience: AUDIENCE, ip: "203.0.113.12" }, other.verify, limiter(), NOW)).rejects.toMatchObject({ status: 401 });
        expect(store.rows[0].sellerGoogleId).toBe("sub-marina");
        store.rows[0].sellerGoogleId = null;
        store.binds.push("race:seller-1");
        await expect(loginSellerWithGoogle(store, { credential: "corrida", audience: AUDIENCE, ip: "203.0.113.13" }, verifier(account()).verify, limiter(), NOW)).rejects.toMatchObject({ status: 401 });
        expect(store.rows[0].sellerGoogleId).toBe("other-sub");
    });

    it("devolve escolha para dois espaços e sessão direta para um", async () => {
        const many = new MemoryAuth();
        many.rows.push(marina(), marina({ partnershipId: "seller-2", venueId: "venue-2", venueName: "Sítio" }));
        const choice = await loginSellerWithGoogle(many, { credential: "token", audience: AUDIENCE, ip: "203.0.113.14" }, verifier(account()).verify, limiter(), NOW);
        expect(choice).toMatchObject({
            venues: [
                { venueId: "venue-1", venueName: "Casa" },
                { venueId: "venue-2", venueName: "Sítio" },
            ],
        });
        expect("selection" in choice && choice.selection.length > 20).toBe(true);
        expect(JSON.stringify(choice)).not.toMatch(/pix|document|secret|sub-marina|marina@gmail.com/i);
        const one = new MemoryAuth();
        one.rows.push(marina());
        const single = await loginSellerWithGoogle(one, { credential: "token", audience: AUDIENCE, ip: "203.0.113.15" }, verifier(account()).verify, limiter(), NOW);
        expect(single).toEqual(expect.objectContaining({
            venue: { venueId: "venue-1", venueName: "Casa" },
        }));
        expect(Object.keys(single).sort()).toEqual(["expiresAt", "session", "venue"]);
        if (!("session" in single)) throw new Error("sessão ausente");
        const digest = partnerTokenDigest(single.session);
        expect(one.sessions.some((item) => partnerDigestEquals(item.digest, digest) && item.kind === "PANEL")).toBe(true);
        expect(one.sessions.some((item) => JSON.stringify(item).includes(single.session))).toBe(false);
    });

    it("não emite sessão de 10 dias com comprovante vencido", async () => {
        const store = new MemoryAuth();
        store.rows.push(marina(), marina({ partnershipId: "seller-2", venueId: "venue-2", venueName: "Sítio" }));
        const choice = await loginSellerWithGoogle(store, { credential: "token", audience: AUDIENCE, ip: "203.0.113.16" }, verifier(account()).verify, limiter(), NOW);
        if (!("selection" in choice)) throw new Error("escolha ausente");
        const later = new Date(NOW.getTime() + 16 * 60 * 1000);
        await expect(openSellerVenue(store, { selection: choice.selection, venueId: "venue-1", ip: "203.0.113.16" }, limiter(), later)).rejects.toMatchObject({ status: 401 });
        expect(store.sessions.some((item) => item.kind === "PANEL")).toBe(false);
    });

    it("responde 401 quando a sessão expira ou o vendedor é desativado", async () => {
        const store = new MemoryAuth();
        store.rows.push(marina());
        const opened = await loginSellerWithGoogle(store, { credential: "token", audience: AUDIENCE, ip: "203.0.113.17" }, verifier(account()).verify, limiter(), NOW);
        if (!("session" in opened)) throw new Error("sessão ausente");
        const page = await readSellerPortal(store, opened.session, {}, NOW);
        expect(page.profile.name).toBe("Marina");
        expect(JSON.stringify(page)).not.toMatch(/pix|document|secret/i);
        store.active = false;
        await expect(readSellerPortal(store, opened.session, {}, NOW)).rejects.toMatchObject({ status: 401 });
        store.active = true;
        const expired = new Date(NOW.getTime() + 11 * 24 * 60 * 60 * 1000);
        await expect(readSellerPortal(store, opened.session, {}, expired)).rejects.toMatchObject({ status: 401 });
    });

    it("limita tentativas e não cria usuário", async () => {
        const store = new MemoryAuth();
        const gate = createOriginLimiter(1, 60_000);
        const recorded = logs();
        await expect(loginSellerWithGoogle(store, { credential: "ruim", audience: AUDIENCE, ip: "203.0.113.18" }, verifier(null).verify, gate, NOW, recorded.log)).rejects.toBeInstanceOf(SellerAuthError);
        await expect(loginSellerWithGoogle(store, { credential: "ruim", audience: AUDIENCE, ip: "203.0.113.18" }, verifier(account()).verify, gate, NOW, recorded.log)).rejects.toMatchObject({ status: 429, retryAfter: 60 });
        expect(recorded.events[1]).toEqual({ result: "rate_limited", venueCount: 0 });
        const source = [
            "src/use-cases/sellers/seller-auth.ts",
            "src/router/seller-auth.ts",
            "src/repositories/in-prisma/seller-auth-in-prisma-repository.ts",
        ].map((file) => readFileSync(resolve(file), "utf8")).join("\n");
        expect(source).not.toMatch(/userRepository|prisma\.user|registerGoogle/);
    });
});

describe("token do Google", () => {
    it("aceita o token conferido e recusa audiência ou e-mail solto", async () => {
        const body = { iss: "https://accounts.google.com", aud: AUDIENCE, sub: "sub-marina", email: "marina@gmail.com", email_verified: "true", exp: String(Math.floor(NOW.getTime() / 1000) + 60) };
        const fetchImpl = async () => new Response(JSON.stringify(body), { status: 200 });
        const account = await verifyGoogleIdToken("credential-cru", AUDIENCE, fetchImpl, NOW);
        expect(account).toEqual({ sub: "sub-marina", email: "marina@gmail.com", emailVerified: true });
        const wrong = await verifyGoogleIdToken("credential-cru", "outro-cliente", fetchImpl, NOW);
        expect(wrong).toBeNull();
    });
});

describe("projeção sem segredo", () => {
    it("abre a visão geral de vendedor ativo sem secretHash", async () => {
        const identity: PortalIdentity = {
            partnershipId: "seller-1",
            venueId: "venue-1",
            venueName: "Casa",
            hosts: [],
            contactId: null,
            sellerManaged: true,
            enabled: true,
            revoked: false,
            accessVersion: 1,
            secretExpiresAt: null,
            hasSecret: false,
            rateBps: 1000,
            publicCode: "codigo",
            profileName: "Marina",
            profileRole: null,
            profileCategory: null,
        };
        const orders: PortalOrder[] = [];
        const store: PortalStore = {
            findBySecret: async () => null,
            findByContact: async () => null,
            findBySession: async () => null,
            insertSession: async () => undefined,
            listOrders: async () => orders,
            preview: async () => null,
        };
        const page = await readManagedPortal(store, identity);
        expect(page.summary.requests).toBe(0);
        expect(page.profile.name).toBe("Marina");
    });
});

describe("rota /seller-auth/google", () => {
    const servers: Array<{ close: () => Promise<void> }> = [];
    afterEach(async () => {
        await Promise.all(servers.splice(0).map((server) => server.close()));
    });

    it("manda só o credential ao verificador", async () => {
        const store = new MemoryAuth();
        store.rows.push(marina());
        const seen: string[] = [];
        const app = express();
        app.use(express.json());
        app.use("/seller-auth", sellerAuthRoutes(store, async (credential) => {
            seen.push(credential);
            return account();
        }, limiter(), AUDIENCE));
        const server = createServer(app);
        await new Promise<void>((resolveListen) => server.listen(0, resolveListen));
        servers.push({ close: () => new Promise((resolveClose) => server.close(() => resolveClose())) });
        const port = (server.address() as AddressInfo).port;
        const response = await fetch(`http://127.0.0.1:${port}/seller-auth/google`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ credential: "token-google", email: "forjado@gmail.com", sub: "forjado" }),
        });
        expect(response.status).toBe(201);
        expect(seen).toEqual(["token-google"]);
        const payload = await response.json() as { session?: string };
        expect(payload.session).toBeTruthy();
    });

    it("consulta e marca os avisos no escopo da sessão legada", async () => {
        const store = new MemoryAuth();
        store.rows.push(marina());
        const notice = { id: "proposal-1", kind: "REFERRAL", partnershipId: "seller-1", venueId: "venue-1",
            sourceKey: "referral:ref-1", createdAt: new Date().toISOString(), readAt: null } as const;
        let records: SellerNoticeRow[] = [notice, { ...notice, id: "proposal-2", partnershipId: "seller-2" }];
        const app = express();
        app.use(express.json());
        app.use("/seller-auth", sellerAuthRoutes(store, async () => account(), limiter(), AUDIENCE, {
            list: async () => records,
            markRead: async (partnershipId, ids, at) => {
                records = markSellerNoticesRead(records, partnershipId, ids === "all" ? records.map(({ id }) => id) : ids, at);
            },
            proposal: async (partnershipId, id) => partnershipId === "seller-1" && id === notice.id
                ? { ref: "reference", event: "Evento", date: "2026-12-13", closed: false, rateBps: 1000, basis: "0", amount: "0", status: "OPEN" }
                : null,
        }));
        const server = createServer(app);
        await new Promise<void>((listen) => server.listen(0, "127.0.0.1", listen));
        servers.push({ close: () => new Promise((close) => server.close(() => close())) });
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/seller-auth`;
        const login = await fetch(`${url}/google`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: "fixture" }) });
        const { session } = await login.json() as { session: string };
        const headers = { "x-seller-session": session, "content-type": "application/json" };
        expect((await fetch(`${url}/notices`)).status).toBe(401);
        const list = await fetch(`${url}/notices?type=proposal&read=unread`, { headers });
        expect(await list.json()).toMatchObject({ items: [{ id: "proposal-1" }], total: 1, summary: { unread: 1 } });
        const detail = (id: string) => fetch(`${url}/notices/${id}/proposal`, { headers }).then((response) => response.json());
        expect(await detail("proposal-1")).toMatchObject({ proposal: { ref: "reference" } });
        expect(await detail("proposal-2")).toEqual({ proposal: null });
        expect((await fetch(`${url}/notices/read`, { method: "POST", headers, body: JSON.stringify({ all: true }) })).status).toBe(204);
        expect(records.find(({ id }) => id === "proposal-1")?.readAt).toBeTruthy();
        expect(records.find(({ id }) => id === "proposal-2")?.readAt).toBeNull();
    });
});
