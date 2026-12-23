import express from "express";
import { sign } from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { venueDocumentationRoutes } from "./venue-documentation";

const { db, s3Send } = vi.hoisted(() => ({
    db: {
        $transaction: vi.fn(), $queryRaw: vi.fn(),
        venue: { findUnique: vi.fn() },
        userVenuePermission: { findFirst: vi.fn(), findMany: vi.fn() },
        proposal: { findFirst: vi.fn() },
        payment: { findFirst: vi.fn() },
        document: { findFirst: vi.fn() },
        venueDocumentFolder: { findFirst: vi.fn(), findMany: vi.fn() },
        venueDocumentAsset: { create: vi.fn(), upsert: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
        venueDocumentItem: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn() },
        user: { findMany: vi.fn() },
        venueDocumentOperation: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
        venueAuditEvent: { create: vi.fn() },
    },
    s3Send: vi.fn(),
}));
vi.mock("../services/prisma-client", () => ({ default: db }));
vi.mock("../services/upload-config-sw", () => ({ s3Client: { send: s3Send } }));

const venue = "space-a";
const actor = "user-a";
const secret = "local-fixture-secret-key";
const privateFile = "https://fixture-bucket.s3.us-east-1.amazonaws.com/receipt.png";
const all = "MANAGE_VENUE_DOCUMENTATION,VIEW_PROPOSAL_DOCUMENTS,VIEW_PROPOSAL_PAYMENTS,SEND_PROPOSAL_DOCUMENTS";
const membership = { id: "member-a", permissions: all };
const folder = {
    id: "company", venueId: venue, parentId: null, name: "Empresa", restricted: true, memberIds: [membership.id],
};

let server: Server;
let base: string;

function request(path: string, options: RequestInit = {}, space = venue) {
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${sign({ id: actor }, secret)}`);
    if (typeof options.body === "string") headers.set("Content-Type", "application/json");
    return fetch(`${base}/venues/${space}/documentation${path}`, { ...options, headers });
}

function multipart(name: string, content: string, command: unknown) {
    const form = new FormData();
    form.append("command", JSON.stringify(command));
    form.append("file", new Blob([content]), name);
    return form;
}

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/venues/:venueId/documentation", venueDocumentationRoutes);
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("JWT_SECRET_KEY", secret);
    vi.stubEnv("AWS_BUCKET_NAME", "fixture-bucket");
    vi.stubEnv("AWS_REGION", "us-east-1");
    db.$transaction.mockImplementation(async (callback) => callback(db));
    db.$queryRaw.mockResolvedValue([{ id: venue }]);
    db.venue.findUnique.mockResolvedValue({ organizationId: "org-a" });
    db.userVenuePermission.findFirst.mockResolvedValue(membership);
    db.userVenuePermission.findMany.mockResolvedValue([membership]);
    db.venueDocumentFolder.findFirst.mockResolvedValue(folder);
    db.venueDocumentOperation.findUnique.mockResolvedValue(null);
    db.venueDocumentItem.findFirst.mockResolvedValue(null);
    db.venueDocumentItem.create.mockResolvedValue({ id: "library-item" });
    db.venueAuditEvent.create.mockResolvedValue({ id: "audit-1" });
    s3Send.mockResolvedValue({});
});
afterEach(() => vi.unstubAllEnvs());

describe("Documentação do espaço", () => {
    it("conta apenas pastas e arquivos autorizados, sem consultar o storage", async () => {
        db.venueDocumentFolder.findMany.mockResolvedValue([
            folder, { ...folder, id: "open", restricted: false }, { ...folder, id: "hidden", memberIds: ["another-member"] },
        ]);
        db.venueDocumentItem.findMany.mockResolvedValue([
            { id: "direct", assetId: "visible", folderId: null, name: "Nota.xml" },
            { id: "old", assetId: "missing", folderId: null },
            { id: "contract", assetId: "unavailable", folderId: null },
        ]);
        db.venueDocumentAsset.findMany.mockResolvedValue([
            { id: "visible", kind: "DIRECT_UPLOAD", objectKey: "nota.xml", mime: "application/xml" },
            { id: "unavailable", kind: "GENERATED_CONTRACT", objectKey: "contrato.pdf" },
        ]);
        db.proposal.findFirst.mockResolvedValue(null);
        const response = await request("/summary");
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ folders: 2, files: 1, restrictedFolders: 1 });
        expect(s3Send).not.toHaveBeenCalled();
    });

    it("ordena no banco e aplica o formato antes de fechar a página", async () => {
        const first = Array.from({ length: 75 }, (_, index) => ({
            id: String(index), folderId: null, name: "Imagem.png", assetId: "image",
            createdAt: new Date("2025-02-01"),
        }));
        const xml = { id: "xml", folderId: null, name: "Nota.XML", assetId: "legacy", createdAt: new Date("2025-01-01") };
        db.venueDocumentItem.findMany.mockResolvedValueOnce(first).mockResolvedValueOnce([xml]);
        db.venueDocumentAsset.findMany.mockResolvedValue([
            { id: "image", kind: "DIRECT_UPLOAD", objectKey: "imagem.png", mime: "image/png" },
            { id: "legacy", kind: "DIRECT_UPLOAD", objectKey: "nota.xml", mime: null },
        ]);
        db.user.findMany.mockResolvedValue([]);
        const response = await request("/entries?sort=recent&format=xml");
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ items: [{ id: "xml", format: "xml" }], nextCursor: null });
        expect(db.venueDocumentItem.findMany).toHaveBeenCalledTimes(2);
        expect(db.venueDocumentItem.findMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
        expect(db.venueDocumentItem.findMany.mock.calls[1][0].where.AND[1].OR[1]).toMatchObject({ id: { lt: "74" } });
        expect(s3Send).not.toHaveBeenCalled();
    });

    it("busca subpastas do nível selecionado com ordenação na API", async () => {
        db.venueDocumentFolder.findMany.mockResolvedValue([folder]);
        const response = await request("/folders?q=empresa&sort=oldest");
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ folders: [{ id: folder.id }], nextCursor: null });
        expect(db.venueDocumentFolder.findMany.mock.calls[0][0]).toMatchObject({
            where: { AND: [{ parentId: null, venueId: venue, AND: [{ OR: [{ nameKey: { startsWith: "empresa" } }, { nameKey: { contains: " empresa" } }] }] }] },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
    });

    it("abre a biblioteca em qualquer espaço com vínculo e permissão, mesmo com allowlist antiga", async () => {
        vi.stubEnv("VENUE_DOCUMENTATION_SPACE_IDS", "other-space");
        vi.stubEnv("VENUE_DOCUMENTATION_DISABLED_ORIGINS", "DIRECT_UPLOAD,PAYMENT_RECEIPT");
        const allowed = await request("/capabilities");
        expect(allowed.status).toBe(200);
        expect(await allowed.json()).toEqual({ edit: true, manage: true });
        db.venue.findUnique.mockResolvedValueOnce(null);
        expect((await request("/capabilities", {}, "space-b")).status).toBe(404);
        db.userVenuePermission.findFirst.mockResolvedValue(null);
        expect((await request("/capabilities")).status).toBe(404);
        db.userVenuePermission.findFirst.mockResolvedValue({ id: "member-a", permissions: "VIEW_VENUE_PROPOSALS" });
        expect((await request("/capabilities")).status).toBe(404);
        expect(s3Send).not.toHaveBeenCalled();
    });

    it("canoniza comprovante do pagamento e seu espelho sem repetir o vínculo", async () => {
        db.document.findFirst.mockResolvedValue({ imageUrl: privateFile, paymentId: "payment-a" });
        db.payment.findFirst.mockResolvedValue({ imageUrl: privateFile });
        db.venueDocumentAsset.upsert.mockResolvedValue({ id: "canonical-asset" });
        db.venueDocumentItem.findFirst
            .mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "library-item" });
        const selected = [{ kind: "PAYMENT_RECEIPT", id: "payment-a" }, { kind: "PROPOSAL_DOCUMENT", id: "mirror-a" }];
        const sources = await request("/sources", { method: "POST", body: JSON.stringify({ sources: selected }) });
        expect(sources.status).toBe(200);
        const metadata = await sources.json();
        expect(metadata.sources[0].version).toBe(metadata.sources[1].version);
        expect(JSON.stringify(metadata)).not.toContain(privateFile);
        const payload = JSON.stringify({
            sources: selected.map((item, index) => ({ ...item, version: metadata.sources[index].version })),
            destination: { folderId: "company" },
        });
        const linked = await request("/links", { method: "POST", body: payload, headers: { "Idempotency-Key": randomUUID() } });
        expect(linked.status).toBe(200);
        expect((await linked.json()).items).toEqual([
            { id: "library-item", folderId: "company", alreadyLinked: false },
            { id: "library-item", folderId: "company", alreadyLinked: true },
        ]);
        expect(db.venueDocumentItem.create).toHaveBeenCalledTimes(1);
        expect(db.venueDocumentAsset.upsert.mock.calls[1][0].create).toMatchObject({ kind: "PAYMENT_RECEIPT", sourceId: "payment-a" });
        expect(s3Send).not.toHaveBeenCalled();
    });

    it("impede arquivar comprovante espelho sem autorização financeira", async () => {
        db.userVenuePermission.findFirst.mockResolvedValue({ id: "member-a", permissions: "EDIT_VENUE_DOCUMENTATION,VIEW_PROPOSAL_DOCUMENTS" });
        db.document.findFirst.mockResolvedValue({ imageUrl: privateFile, paymentId: "payment-a" });
        db.payment.findFirst.mockResolvedValue({ imageUrl: privateFile });
        const response = await request("/sources", {
            method: "POST", body: JSON.stringify({ sources: [{ kind: "PROPOSAL_DOCUMENT", id: "mirror-a" }] }),
        });
        expect(response.status).toBe(404);
        expect(db.venueDocumentAsset.upsert).not.toHaveBeenCalled();
    });

    it("salva XML direto por multipart e serve o original somente como anexo", async () => {
        const id = randomUUID();
        const xml = '<?xml version="1.0"?><nota />';
        let stored: Record<string, unknown>;
        let operation: Record<string, unknown>;
        db.venueDocumentOperation.create.mockImplementation(async ({ data }) => {
            operation = { ...data, result: null, cancelledAt: null };
            db.venueDocumentOperation.findUnique.mockResolvedValue(operation);
            return operation;
        });
        db.venueDocumentAsset.upsert.mockImplementation(async ({ create }) => {
            stored = { ...create, id: "asset" };
            return stored;
        });
        db.venueDocumentOperation.update.mockImplementation(async ({ data }) => Object.assign(operation, data));
        db.venueDocumentAsset.findUnique.mockResolvedValue(null);
        const response = await request("/uploads", {
            method: "POST",
            headers: { "Idempotency-Key": id },
            body: multipart("nota.xml", xml, { destination: { folderId: null } }),
        });
        expect(response.status).toBe(200);
        expect(db.venueDocumentAsset.upsert.mock.calls[0][0].create).toMatchObject({ mime: "application/xml", kind: "DIRECT_UPLOAD" });
        expect(s3Send.mock.calls[0][0].input.Body).toEqual(Buffer.from(xml));
        db.venueDocumentAsset.findFirst.mockResolvedValue(stored!);
        db.venueDocumentItem.findFirst.mockResolvedValue({ id: "library-item", assetId: "asset", folderId: null, name: "nota.xml" });
        s3Send.mockResolvedValue({ Body: Readable.from([Buffer.from(xml)]), ContentType: "application/xml" });
        const file = await request("/items/library-item/file?disposition=inline");
        expect(file.status).toBe(200);
        expect(file.headers.get("Content-Disposition")).toMatch(/^attachment/);
        expect(await file.text()).toBe(xml);
    });

    it("bloqueia um PDF de contrato na raiz antes de escrever o objeto", async () => {
        db.proposal.findFirst.mockResolvedValue({ id: "proposal-a" });
        const response = await request("/uploads", {
            method: "POST", headers: { "Idempotency-Key": randomUUID() },
            body: multipart("contrato.pdf", "%PDF-1.5\nfixture", {
                destination: { folderId: null },
                contract: { proposalId: "proposal-a", variant: "PJ", generatedAt: new Date().toISOString(), generationId: randomUUID() },
            }),
        });
        expect(response.status).toBe(409);
        expect((await response.json()).code).toBe("DESTINATION_INCOMPATIBLE");
        expect(s3Send).not.toHaveBeenCalled();
    });

    it("arquiva exatamente os bytes do contrato e o novo clique usa o mesmo arquivo", async () => {
        const pdf = "%PDF-1.5\nfixture-contrato";
        const contract = { proposalId: "proposal-a", variant: "PF", generatedAt: new Date().toISOString(), generationId: randomUUID() };
        const command = { destination: { folderId: "company" }, contract };
        let asset: Record<string, unknown> | undefined;
        let linked = false;
        const ops = new Map<string, Record<string, unknown>>();
        db.proposal.findFirst.mockResolvedValue({ id: "proposal-a" });
        db.venueDocumentOperation.findUnique.mockImplementation(async ({ where }) => ops.get(where.venueId_actorId_id.id) ?? null);
        db.venueDocumentOperation.create.mockImplementation(async ({ data }) => {
            const row = { ...data, result: null, cancelledAt: null };
            ops.set(row.id, row);
            return row;
        });
        db.venueDocumentOperation.update.mockImplementation(async ({ where, data }) =>
            Object.assign(ops.get(where.venueId_actorId_id.id) ?? {}, data));
        db.venueDocumentAsset.findUnique.mockImplementation(async () => asset ?? null);
        db.venueDocumentAsset.upsert.mockImplementation(async ({ create }) => asset ??= { ...create, id: "contract-asset" });
        db.venueDocumentItem.findFirst.mockImplementation(async ({ where }) =>
            linked && where.assetId === "contract-asset" ? { id: "library-item" } : null);
        db.venueDocumentItem.create.mockImplementation(async () => { linked = true; return { id: "library-item" }; });
        const save = () => request("/uploads", {
            method: "POST", headers: { "Idempotency-Key": randomUUID() },
            body: multipart("contrato.pdf", pdf, command),
        });
        const first = await save();
        expect(first.status).toBe(200);
        const second = await save();
        expect(second.status).toBe(200);
        expect((await second.json()).items[0].alreadyLinked).toBe(true);
        expect(s3Send).toHaveBeenCalledTimes(1);
        expect(s3Send.mock.calls[0][0].input.Body).toEqual(Buffer.from(pdf));
        expect(asset?.details).toEqual(contract);
    });

    it("nega um download quando o usuário perde a audiência da pasta", async () => {
        db.venueDocumentItem.findFirst.mockResolvedValue({ id: "file", folderId: "company", assetId: "private" });
        db.venueDocumentFolder.findFirst.mockResolvedValue({ ...folder, memberIds: ["another-member"] });
        const response = await request("/items/file/file");
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ code: "RESOURCE_UNAVAILABLE", message: "Este conteúdo não está disponível." });
        expect(s3Send).not.toHaveBeenCalled();
    });
});
