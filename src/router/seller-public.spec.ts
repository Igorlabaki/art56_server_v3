import { createServer } from "http";
import { readFileSync } from "fs";
import { sign } from "jsonwebtoken";
import { AddressInfo } from "net";
import { resolve } from "path";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sellerRoutes } from "./sellers";
import { sellerPublicRoutes } from "./seller-public";

vi.mock("../services/prisma-client", () => ({
    default: {
        venue: { findUnique: vi.fn(async () => null) },
        userVenuePermission: { findFirst: vi.fn(async () => null) },
    },
}));

type Row = {
    id: string;
    venueId: string;
    sellerName: string;
    sellerWhatsapp: string;
    sellerDocument: string;
    sellerPix: string;
    sellerEmail: string | null;
    enabled: boolean;
    rateBps: number | null;
    contactId: string | null;
    sellerManaged: boolean;
    publicCode: string;
};

type Audit = {
    actorId: string | null;
    systemOrigin: boolean;
    action: string;
    after: unknown;
};

const venues = [
    { id: "venue-casa", name: "Casa" },
    { id: "venue-outra", name: "Outra" },
];

function memoryDb() {
    const rows: Row[] = [];
    const audits: Audit[] = [];
    return {
        rows,
        audits,
        venue: {
            findFirst: async (args: { where: { id?: string; name?: string } }) => {
                const found = venues.find((venue) => venue.id === args.where.id || venue.name === args.where.name);
                return found ? { id: found.id } : null;
            },
        },
        $transaction: async (fn: (tx: {
            partnership: {
                findFirst(args: { where: { venueId: string; OR: Array<{ sellerWhatsapp?: string; sellerDocument?: string }> } }): Promise<{ id: string } | null>;
                create(args: { data: Row }): Promise<{ id: string; enabled: boolean; rateBps: number | null; contactId: string | null }>;
            };
            partnerAudit: { create(args: { data: Audit }): Promise<Audit> };
        }) => Promise<unknown>) => fn({
            partnership: {
                findFirst: async (args) => {
                    const whatsapp = args.where.OR.find((item) => item.sellerWhatsapp)?.sellerWhatsapp;
                    const document = args.where.OR.find((item) => item.sellerDocument)?.sellerDocument;
                    const found = rows.find((row) => row.venueId === args.where.venueId && (row.sellerWhatsapp === whatsapp || row.sellerDocument === document));
                    return found ? { id: found.id } : null;
                },
                create: async (args) => {
                    const row = { ...args.data, id: `seller-${rows.length + 1}` };
                    rows.push(row);
                    return { id: row.id, enabled: row.enabled, rateBps: row.rateBps, contactId: row.contactId };
                },
            },
            partnerAudit: {
                create: async (args) => {
                    audits.push(args.data);
                    return args.data;
                },
            },
        }),
    };
}

function body(extra: Record<string, unknown> = {}) {
    return {
        legalName: "Marina Souza Lima",
        whatsapp: "(11) 98888-7777",
        pix: "marina@pix.test",
        document: "123.456.789-09",
        email: "marina@pessoa.test",
        ...extra,
    };
}

async function listen(app: express.Express) {
    const server = createServer(app);
    await new Promise<void>((resolveListen) => server.listen(0, resolveListen));
    const port = (server.address() as AddressInfo).port;
    return {
        server,
        url: `http://127.0.0.1:${port}`,
    };
}

describe("cadastro público do vendedor", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);

    afterEach(() => {
        info.mockClear();
    });

    it("grava inativo sem sessão e não devolve PIX nem código", async () => {
        const db = memoryDb();
        const app = express();
        app.use(express.json());
        app.use("/venues/:venueKey/sellers/public", sellerPublicRoutes({ db: db as never }));
        const { server, url } = await listen(app);
        const response = await fetch(`${url}/venues/Casa/sellers/public`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
            body: JSON.stringify(body()),
        });
        const payload = await response.json();
        server.close();
        expect(response.status).toBe(201);
        expect(payload).toEqual({ message: "Cadastro realizado." });
        expect(JSON.stringify(payload)).not.toMatch(/marina@pix\.test|12345678909|11988887777|marina@pessoa\.test/);
        expect(db.rows[0]).toMatchObject({
            venueId: "venue-casa",
            sellerName: "Marina Souza Lima",
            sellerWhatsapp: "11988887777",
            sellerDocument: "12345678909",
            enabled: false,
            rateBps: null,
            contactId: null,
            sellerManaged: true,
        });
        expect(db.audits[0]).toMatchObject({
            actorId: null,
            systemOrigin: true,
            action: "CREATE_SELLER",
            after: { enabled: false, rateBps: null, linked: false },
        });
        const logged = info.mock.calls.map((call) => String(call[0])).join("\n");
        expect(logged).toContain("\"outcome\":\"created\"");
        expect(logged).not.toMatch(/marina@pix\.test|12345678909|11988887777|marina@pessoa\.test|sellerPix|publicCode/);
        expect(JSON.stringify(db.audits)).not.toMatch(/marina@pix\.test|12345678909|11988887777|marina@pessoa\.test/);
    });

    it("recusa taxa e não grava", async () => {
        const db = memoryDb();
        const app = express();
        app.use(express.json());
        app.use("/venues/:venueKey/sellers/public", sellerPublicRoutes({ db: db as never }));
        const { server, url } = await listen(app);
        const response = await fetch(`${url}/venues/Casa/sellers/public`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.11" },
            body: JSON.stringify(body({ enabled: true, rateBps: 1000 })),
        });
        const payload = await response.json();
        server.close();
        expect(response.status).toBe(400);
        expect(payload).toEqual({ message: "Confira os dados do vendedor." });
        expect(db.rows).toHaveLength(0);
    });

    it("documento repetido no espaço responde 409 e o mesmo documento em outro espaço grava", async () => {
        const db = memoryDb();
        const app = express();
        app.use(express.json());
        app.use("/venues/:venueKey/sellers/public", sellerPublicRoutes({ db: db as never }));
        const { server, url } = await listen(app);
        const headers = { "content-type": "application/json", "x-forwarded-for": "203.0.113.12" };
        const first = await fetch(`${url}/venues/Casa/sellers/public`, { method: "POST", headers, body: JSON.stringify(body()) });
        const duplicate = await fetch(`${url}/venues/Casa/sellers/public`, {
            method: "POST",
            headers,
            body: JSON.stringify(body({ whatsapp: "11977776666" })),
        });
        const other = await fetch(`${url}/venues/Outra/sellers/public`, {
            method: "POST",
            headers,
            body: JSON.stringify(body({ whatsapp: "11966665555" })),
        });
        const missing = await fetch(`${url}/venues/Sumiu/sellers/public`, { method: "POST", headers, body: JSON.stringify(body({ whatsapp: "11955554444", document: "987.654.321-00" })) });
        const duplicateBody = await duplicate.json();
        const missingBody = await missing.json();
        server.close();
        expect(first.status).toBe(201);
        expect(duplicate.status).toBe(409);
        expect(duplicateBody).toEqual({ message: "Já existe um cadastro com estes dados." });
        expect(other.status).toBe(201);
        expect(db.rows.map((row) => row.venueId)).toEqual(["venue-casa", "venue-outra"]);
        expect(missing.status).toBe(404);
        expect(missingBody).toEqual({ message: "Espaço indisponível." });
    });

    it("o sexto envio do mesmo IP responde 429", async () => {
        const db = memoryDb();
        const app = express();
        app.use(express.json());
        app.use("/venues/:venueKey/sellers/public", sellerPublicRoutes({ db: db as never }));
        const { server, url } = await listen(app);
        const headers = { "content-type": "application/json", "x-forwarded-for": "203.0.113.13" };
        const statuses: number[] = [];
        for (let index = 0; index < 6; index += 1) {
            const response = await fetch(`${url}/venues/Casa/sellers/public`, {
                method: "POST",
                headers,
                body: JSON.stringify(body({
                    whatsapp: `119000000${index}`,
                    document: `1000000000${index}`,
                    pix: `chave${index}@pix.test`,
                    email: `pessoa${index}@pessoa.test`,
                })),
            });
            statuses.push(response.status);
        }
        server.close();
        expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
        expect(db.rows).toHaveLength(5);
    });

    it("a rota de gestão sem permissão segue 403 e a pública fica fora dela", async () => {
        process.env.JWT_SECRET_KEY = "seller-public-spec";
        const app = express();
        app.use(express.json());
        app.use("/venues/:venueKey/sellers/public", sellerPublicRoutes({ db: memoryDb() as never }));
        app.use("/venues/:venueId/sellers", sellerRoutes);
        const { server, url } = await listen(app);
        const token = sign({ id: "user-1" }, "seller-public-spec");
        const managed = await fetch(`${url}/venues/Casa/sellers`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(body({ partnerContactId: null, enabled: false, rateBps: null })),
        });
        server.close();
        expect(managed.status).toBe(403);
        const serverSource = readFileSync(resolve(__dirname, "../server.ts"), "utf8");
        const sellersSource = readFileSync(resolve(__dirname, "./sellers.ts"), "utf8");
        const publicMount = serverSource.indexOf("'/venues/:venueKey/sellers/public'");
        const manageMount = serverSource.indexOf("'/venues/:venueId/sellers'");
        expect(publicMount).toBeGreaterThan(-1);
        expect(publicMount).toBeLessThan(manageMount);
        expect(sellersSource).toMatch(/sellerRoutes\.use\(ensureAuthenticate/);
        expect(sellersSource).not.toContain("sellers/public");
    });
});
