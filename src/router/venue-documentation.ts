import { PutObjectCommand } from "@aws-sdk/client-s3";
import { createHash, randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import prisma from "../services/prisma-client";
import { s3Client } from "../services/upload-config-sw";
import { fileType } from "../use-cases/tasks/rules";
import {
    addItem, confirmAudience, createFolder, destinationPath, documentationSummary, entries, folderImpact, listTrash, loadItem, patchFolder,
    patchItem, publicFolder, restore, trashFolder, trashItem, visibleChildren,
} from "../use-cases/venue-documentation/library";
import {
    destinationInput, fail, fingerprint, folderInput, folderPath, getViewer,
    folderKey, identifier, lockVenue, nameFields, requireEdit, requireManage, requirePath, sourceInput, unavailable, uploadLimit,
    type Db, type Viewer,
} from "../use-cases/venue-documentation/rules";
import { downloadSource, ownFileSource, resolveSource, type FileSource } from "../use-cases/venue-documentation/sources";
import { accessActor } from "./venue-access";

export const venueDocumentationRoutes = Router({ mergeParams: true });
venueDocumentationRoutes.use(ensureAuthenticate, (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
});

function route(handler: (req: Request, res: Response, a: Viewer) => Promise<unknown>, conflict = "DESTINATION_CHANGED") {
    return async (req: Request, res: Response) => {
        try {
            const venueId = identifier.parse(req.params.venueId);
            const a = await getViewer(prisma, venueId, accessActor(req));
            const result = await handler(req, res, a);
            if (!res.headersSent) res.json(result ?? { ok: true });
        } catch (error) {
            if (res.headersSent) {
                if (!res.destroyed) res.destroy();
                return;
            }
            const issue = error as { status?: number; code?: string; message?: string };
            if (error instanceof z.ZodError) {
                res.status(422).json({ code: "INVALID_INPUT", message: "Confira os dados e tente novamente." });
            } else if (issue.status && issue.code) {
                res.status(issue.status).json({ code: issue.code, message: issue.message });
            } else if (issue.code === "P2002") {
                res.status(409).json({
                    code: conflict, message: conflict === "RESTORE_NAME_TAKEN" ? "Já existe um item com esse nome no destino."
                        : conflict === "FOLDER_NAME_TAKEN" ? "Já existe uma pasta com esse nome aqui."
                            : conflict === "FILE_NAME_TAKEN" ? "Já existe um arquivo com esse nome nesta pasta."
                                : "O destino mudou. Atualize e tente novamente.",
                });
            } else if (issue.code === "P2034") {
                res.status(409).json({ code: "DESTINATION_CHANGED", message: "O destino mudou. Atualize e tente novamente." });
            } else {
                const correlation = randomUUID();
                console.error("Falha de Documentação", {
                    correlation, venueId: req.params.venueId, code: issue.code ?? "UNEXPECTED_ERROR",
                    name: error instanceof Error ? error.name : "UnknownError",
                });
                res.status(500).json({ code: "UNEXPECTED_ERROR", message: "Não conseguimos concluir esta ação. Tente novamente em instantes." });
            }
        }
    };
}

async function write<T>(a: Viewer, operation: (db: Db, authenticated: Viewer) => Promise<T>, managing = false) {
    return prisma.$transaction(async (db) => {
        await lockVenue(db, a.venueId);
        const authenticated = await getViewer(db, a.venueId, a.actorId);
        if (managing) requireManage(authenticated);
        else requireEdit(authenticated);
        return operation(db, authenticated);
    }, { isolationLevel: "ReadCommitted", timeout: 15000 });
}

const listOptions = z.object({
    q: z.string().trim().max(120).default(""), cursor: identifier.optional(),
    sort: z.enum(["name", "recent", "oldest"]).default("name"),
});
const listInput = listOptions.extend({ folderId: identifier.optional(), format: z.enum(["pdf", "image", "xml", "other"]).optional() });
const sourcesInput = z.object({ sources: sourceInput.array().min(1).max(20) }).strict();
const linkInput = sourcesInput.extend({ destination: destinationInput, keepBoth: z.boolean().optional() });
const changeFolder = z.object({
    revision: z.number().int().nonnegative(), name: z.string().max(500).optional(),
    parentId: identifier.nullable().optional(), scope: z.enum(["INHERIT", "RESTRICTED"]).optional(),
    memberIds: identifier.array().max(100).optional(),
}).strict();
const changeItem = z.object({
    revision: z.number().int().nonnegative(), name: z.string().max(500).optional(), folderId: identifier.nullable().optional(),
}).strict();
const restoreInput = z.object({
    name: z.string().max(500).optional(), folderId: identifier.nullable().optional(), skipUnavailable: z.boolean().optional(),
}).strict();
const operationId = z.string().uuid();
const operationKey = (a: Viewer, id: string) => ({ venueId_actorId_id: { venueId: a.venueId, actorId: a.actorId, id } });
const resultSchema = z.object({
    folderId: identifier.nullable(),
    items: z.array(z.object({ id: identifier, folderId: identifier.nullable(), alreadyLinked: z.boolean() })),
});
type OperationResult = z.infer<typeof resultSchema>;

async function visibleResult(db: Db, a: Viewer, raw: unknown) {
    const result = resultSchema.parse(raw);
    requirePath(a, await folderPath(db, a.venueId, result.folderId));
    for (const item of result.items) await loadItem(db, a, item.id);
    return result;
}

venueDocumentationRoutes.get("/entries", route(async (req, _res, a) => {
    const input = listInput.parse(req.query);
    return entries(prisma, a, input.folderId ?? null, input.q, input.cursor, input.sort, input.format);
}));

venueDocumentationRoutes.get("/summary", route(async (req, _res, a) => {
    const id = identifier.optional().parse(req.query.folderId);
    return documentationSummary(prisma, a, id ?? null);
}));

venueDocumentationRoutes.get("/capabilities", route(async (_req, _res, a) => ({
    edit: a.edit, manage: a.manage,
})));

venueDocumentationRoutes.get("/folders", route(async (req, _res, a) => {
    const id = identifier.optional().parse(req.query.parentId);
    const { cursor, sort, q } = listOptions.parse(req.query);
    const path = await folderPath(prisma, a.venueId, id ?? null);
    return { ...await visibleChildren(prisma, a, id ?? null, path, cursor, sort, q), breadcrumbs: path.map(publicFolder) };
}));

venueDocumentationRoutes.get("/members", route(async (req, _res, a) => {
    requireManage(a);
    const id = identifier.optional().parse(req.query.folderId);
    const path = id ? await folderPath(prisma, a.venueId, id) : [];
    requirePath(a, path);
    const memberships = await prisma.userVenuePermission.findMany({
        where: { venueId: a.venueId, userOrganization: { organizationId: a.organizationId } },
        select: { id: true, permissions: true, userOrganization: { select: { user: { select: { username: true } } } } },
    });
    return {
        selected: path.at(-1)?.memberIds ?? [],
        members: memberships.map((member) => ({
            id: member.id, name: member.userOrganization.user.username ?? "Pessoa da equipe",
        })),
    };
}));

venueDocumentationRoutes.get("/folders/:id/impact", route(async (req, _res, a) => {
    requireManage(a);
    return folderImpact(prisma, a, identifier.parse(req.params.id));
}));

venueDocumentationRoutes.post("/folders", route((req, _res, a) => write(a, async (db, viewer) => {
    const path = await createFolder(db, viewer, folderInput.parse(req.body));
    return publicFolder(path.at(-1)!);
}), "FOLDER_NAME_TAKEN"));

venueDocumentationRoutes.patch("/folders/:id", route((req, _res, a) =>
    write(a, (db, viewer) => patchFolder(db, viewer, identifier.parse(req.params.id), changeFolder.parse(req.body))), "FOLDER_NAME_TAKEN"));
venueDocumentationRoutes.patch("/items/:id", route((req, _res, a) =>
    write(a, (db, viewer) => patchItem(db, viewer, identifier.parse(req.params.id), changeItem.parse(req.body))), "FILE_NAME_TAKEN"));
venueDocumentationRoutes.delete("/folders/:id", route((req, _res, a) =>
    write(a, (db, viewer) => trashFolder(db, viewer, identifier.parse(req.params.id)), true)));
venueDocumentationRoutes.delete("/items/:id", route((req, _res, a) =>
    write(a, (db, viewer) => trashItem(db, viewer, identifier.parse(req.params.id)), true)));
venueDocumentationRoutes.get("/trash", route(async (req, _res, a) => {
    requireManage(a);
    const cursor = identifier.optional().parse(req.query.cursor);
    return listTrash(prisma, a, cursor);
}));
venueDocumentationRoutes.post("/trash/:id/restore", route((req, _res, a) =>
    write(a, (db, viewer) => restore(db, viewer, identifier.parse(req.params.id), restoreInput.parse(req.body)), true), "RESTORE_NAME_TAKEN"));

venueDocumentationRoutes.post("/sources", route(async (req, _res, a) => {
    requireEdit(a);
    const { sources } = sourcesInput.parse(req.body);
    const details = await Promise.all(sources.map(async (input) => {
        try {
            const source = await resolveSource(prisma, a, input);
            if (input.version && input.version !== source.version) {
                fail(409, "SOURCE_CHANGED", "O arquivo mudou na origem. Abra o registro para adicionar a versão atual.");
            }
            return { ...input, version: source.version, name: input.label || source.name, restricted: source.restricted };
        } catch (error) {
            if (![404, 409].includes((error as { status?: number }).status ?? 0) || sources.length === 1) throw error;
            return null;
        }
    }));
    return { sources: details.filter(Boolean), unavailable: details.filter((item) => !item).length };
}));

venueDocumentationRoutes.post("/destinations/validate", route(async (req, _res, a) => {
    requireEdit(a);
    const input = sourcesInput.partial().extend({
        folderId: identifier.nullable(), contract: z.boolean().optional(),
    }).parse(req.body);
    const path = await folderPath(prisma, a.venueId, input.folderId);
    const sources = await Promise.all((input.sources ?? []).map((source) => resolveSource(prisma, a, source)));
    if (input.contract) sources.push({
        kind: "GENERATED_CONTRACT", id: "", version: "", name: "",
        restricted: true, rules: [["SEND_PROPOSAL_DOCUMENTS"]],
    });
    await confirmAudience(prisma, a, path, sources);
    return { allowed: true };
}));

venueDocumentationRoutes.post("/links", route((req, _res, a) => write(a, async (db, viewer) => {
    const input = linkInput.parse(req.body);
    const id = operationId.parse(req.get("Idempotency-Key"));
    const digest = fingerprint(input);
    const where = operationKey(a, id);
    const previous = await db.venueDocumentOperation.findUnique({ where });
    if (previous) {
        if (previous.fingerprint !== digest) fail(409, "OPERATION_CONFLICT", "Revise o destino e tente novamente.");
        if (previous.result) return visibleResult(db, viewer, previous.result);
    }
    const path = await destinationPath(db, viewer, input.destination);
    const sources: FileSource[] = [];
    for (const selected of input.sources) {
        if (selected.kind === "SERVICE_ARTWORK") {
            await db.$queryRaw`SELECT id FROM service_artwork WHERE id = ${selected.id} AND venueId = ${viewer.venueId} FOR UPDATE`;
        }
        const current = await resolveSource(db, viewer, selected);
        if (selected.version !== current.version) fail(409, "SOURCE_CHANGED", "O arquivo mudou na origem. Abra o registro para adicionar a versão atual.");
        sources.push({ ...current, name: selected.label || current.name });
    }
    await confirmAudience(db, viewer, path, sources);
    const items: OperationResult["items"] = [];
    for (const source of sources) {
        const key = { venueId: a.venueId, kind: source.kind, sourceId: source.id, sourceVersion: source.version };
        const asset = await db.venueDocumentAsset.upsert({
            where: { venueId_kind_sourceId_sourceVersion: key }, update: {},
            create: { ...key, contextId: source.contextId, mime: source.mime },
        });
        items.push(await addItem(db, viewer, path, asset.id, source.name, input.keepBoth ?? false));
    }
    const result = { items, folderId: path.at(-1)?.id ?? null };
    await db.venueDocumentOperation.create({ data: { venueId: a.venueId, actorId: a.actorId, id, fingerprint: digest, result } });
    return result;
})));

const multipart = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: uploadLimit, files: 1, fields: 1, fieldSize: 8192 },
}).single("file");
const uploadInput = z.object({
    destination: destinationInput, keepBoth: z.boolean().optional(), name: z.string().max(500).optional(),
    contract: z.object({
        proposalId: identifier, variant: z.enum(["PF", "PJ"]), generatedAt: z.string().datetime(), generationId: operationId,
    }).strict().optional(),
}).strict();

function uploadMime(file: Express.Multer.File) {
    if (!file.size) fail(422, "EMPTY_FILE", "O arquivo está vazio. Escolha outro.");
    try {
        if (/\.xml$/i.test(file.originalname)) {
            const xml = new TextDecoder("utf-8", { fatal: true }).decode(file.buffer).trimStart();
            if (!/^<(?:\?xml\b|[A-Za-z_:])/u.test(xml) || /<!DOCTYPE|<!ENTITY|\u0000/i.test(xml)) throw new Error("XML inválido");
            return "application/xml";
        }
        return fileType(file.buffer);
    } catch {
        fail(415, "UNSUPPORTED_FILE", "Escolha um PDF, PNG, JPEG, WebP ou XML válido.");
    }
}

venueDocumentationRoutes.post("/uploads", route(async (req, res, a) => {
    requireEdit(a);
    await new Promise<void>((resolve, reject) => multipart(req, res, (error) => {
        if (!error) return resolve();
        const oversized = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
        reject(Object.assign(new Error(oversized ? "Envie um arquivo de até 4 MB." : "Envie um arquivo por vez com o destino selecionado."), {
            status: oversized ? 413 : 422, code: oversized ? "FILE_TOO_LARGE" : "INVALID_INPUT",
        }));
    }));
    if (!req.file) fail(422, "EMPTY_FILE", "Escolha um arquivo para enviar.");
    const file = req.file;
    const mime = uploadMime(file);
    let raw: unknown;
    try { raw = JSON.parse(req.body.command); } catch { fail(422, "INVALID_INPUT", "Confira o destino e tente novamente."); }
    const input = uploadInput.parse(raw);
    if (input.contract && mime !== "application/pdf") fail(415, "UNSUPPORTED_FILE", "Selecione um contrato em PDF.");
    const name = nameFields(input.name ?? file.originalname, 180);
    const id = operationId.parse(req.get("Idempotency-Key"));
    const contentVersion = createHash("sha256").update(file.buffer).digest("hex");
    const digest = fingerprint([input, name.name, contentVersion]);
    const assetScope = {
        venueId: a.venueId, kind: input.contract ? "GENERATED_CONTRACT" : "DIRECT_UPLOAD",
        sourceId: fingerprint([a.actorId, input.contract?.generationId ?? id]),
        sourceVersion: input.contract ? contentVersion : digest,
    };
    const where = operationKey(a, id);
    const reserve = await write(a, async (db, viewer) => {
        const old = await db.venueDocumentOperation.findUnique({ where });
        if (old) {
            if (old.fingerprint !== digest || old.cancelledAt || (!old.objectKey && !old.result)) {
                fail(409, "OPERATION_CONFLICT", "Revise o destino e tente novamente.");
            }
            if (old.result) return old;
            return db.venueDocumentOperation.update({ where, data: { updatedAt: new Date() } });
        }
        const existing = input.contract ? await db.venueDocumentAsset.findUnique({ where: { venueId_kind_sourceId_sourceVersion: assetScope } }) : null;
        const data = {
            venueId: a.venueId, actorId: a.actorId, id, fingerprint: digest,
            objectKey: existing?.objectKey ?? `private-venue-files/${a.venueId}/documentation/${randomUUID()}`,
        };
        const draft = {
            ...data, ...assetScope, contextId: input.contract?.proposalId ?? null,
            mime, size: file.size, details: null, createdAt: new Date(),
        };
        const source = await ownFileSource(db, viewer, draft);
        if ("folderId" in input.destination) {
            await confirmAudience(db, viewer, await folderPath(db, a.venueId, input.destination.folderId), [source]);
            if (!input.keepBoth) {
                const match = await db.venueDocumentItem.findFirst({
                    where: {
                        venueId: a.venueId, folderKey: folderKey(input.destination.folderId), activeSlot: 1,
                        nameKey: name.nameKey, ...(existing ? { assetId: { not: existing.id } } : {}),
                    }, select: { id: true },
                });
                if (match) fail(409, "FILE_NAME_TAKEN", "Já existe um arquivo com esse nome nesta pasta. Quer guardar os dois?");
            }
        } else {
            requirePath(viewer, await folderPath(db, a.venueId, input.destination.newFolder.parentId ?? null));
            if (input.contract && input.destination.newFolder.scope !== "RESTRICTED") {
                fail(409, "DESTINATION_INCOMPATIBLE", "Crie uma pasta restrita para este contrato.");
            }
        }
        return db.venueDocumentOperation.create({ data });
    });
    if (reserve.result) return visibleResult(prisma, a, reserve.result);
    if (!await prisma.venueDocumentAsset.findUnique({ where: { objectKey: reserve.objectKey! }, select: { id: true } })) await s3Client.send(new PutObjectCommand({
        Bucket: process.env.AWS_BUCKET_NAME, Key: reserve.objectKey!, Body: file.buffer, ContentType: mime,
    })).catch(() => fail(503, "ARCHIVE_UNAVAILABLE", "Não foi possível guardar o arquivo agora. Tente novamente."));
    return write(a, async (db, viewer) => {
        const current = await db.venueDocumentOperation.findUnique({ where });
        if (!current?.objectKey || current.cancelledAt) return unavailable();
        if (current.result) return visibleResult(db, viewer, current.result);
        const asset = await db.venueDocumentAsset.upsert({
            where: { venueId_kind_sourceId_sourceVersion: assetScope }, update: {},
            create: { ...assetScope, contextId: input.contract?.proposalId, objectKey: current.objectKey!, mime, size: file.size, details: input.contract },
        });
        const path = await destinationPath(db, viewer, input.destination);
        await confirmAudience(db, viewer, path, [await ownFileSource(db, viewer, asset)]);
        const item = await addItem(db, viewer, path, asset.id, name.name, input.keepBoth ?? false);
        const result = { folderId: item.folderId, items: [item] };
        await db.venueDocumentOperation.update({ where, data: { result } });
        return result;
    });
}));

venueDocumentationRoutes.get("/operations/:id", route(async (req, _res, a) => {
    const row = await prisma.venueDocumentOperation.findUnique({ where: operationKey(a, operationId.parse(req.params.id)) });
    if (!row) return unavailable();
    if (row.cancelledAt) return { status: "failed" };
    return row.result ? { status: "applied", result: await visibleResult(prisma, a, row.result) } : { status: "pending" };
}));

venueDocumentationRoutes.get("/items/:id/file", route(async (req, res, a) => {
    const { item, source } = await loadItem(prisma, a, identifier.parse(req.params.id));
    await downloadSource(prisma, a, source, item.name, req.query.disposition === "inline", res);
}));
