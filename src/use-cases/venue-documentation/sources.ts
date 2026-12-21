import { GetObjectCommand } from "@aws-sdk/client-s3";
import type { Response } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { VenueDocumentAsset } from "@prisma/client";
import { venueFileKey } from "../../services/venue-private-file";
import { s3Client } from "../../services/upload-config-sw";
import { rights as taskRights } from "../tasks/access";
import { fail, fingerprint, unavailable, type Db, type SourceInput, type Viewer } from "./rules";

const imageMimes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
export type FileSource = {
    kind: SourceInput["kind"] | "GENERATED_CONTRACT" | "DIRECT_UPLOAD";
    id: string;
    version: string;
    contextId?: string;
    name: string;
    key?: string;
    mime?: string;
    size?: number;
    rules: readonly (readonly string[])[];
    restricted: boolean;
    taskId?: string;
};

export function canRead(permissions: Set<string>, source: Pick<FileSource, "rules">) {
    return source.rules.every((alternatives) => alternatives.some((permission) => permissions.has(permission)));
}

const documents = ["VIEW_PROPOSAL_DOCUMENTS", "EDIT_PROPOSAL_DOCUMENTS"];
const payments = ["VIEW_PROPOSAL_PAYMENTS", "EDIT_PROPOSAL_PAYMENTS"];
const tasks = ["VIEW_VENUE_TASKS", "EDIT_VENUE_TASKS"];
const expenses = ["VIEW_VENUE_EXPENSES", "EDIT_VENUE_EXPENSES"];
const contract = ["SEND_PROPOSAL_DOCUMENTS"];

function getKey(url: string | null, venueId: string) {
    const key = url && venueFileKey(url, venueId);
    return key || unavailable();
}

function formattedName(title: string, mime: string | undefined, key: string) {
    const suffix = /\.(pdf|png|webp|jpe?g|gif)$/i.exec(key)?.[0] ?? (mime === "application/pdf" ? ".pdf" : "");
    const cleaned = title.replace(/[\u0000-\u001f\u007f/\\]/gu, " ").trim() || "Documento";
    return cleaned.toLowerCase().endsWith(suffix) ? cleaned.slice(0, 180) : cleaned.slice(0, 180 - suffix.length) + suffix;
}

function galleryHas(value: unknown, id: string): boolean {
    return Array.isArray(value) && value.some((entry: unknown) =>
        typeof entry === "object" && entry !== null && "id" in entry && entry.id === id);
}

function savedGalleryHas(value: unknown, id: string): boolean {
    if (Array.isArray(value)) return value.some((entry) => savedGalleryHas(entry, id));
    if (typeof value !== "object" || value === null) return false;
    const row = value as Record<string, unknown>;
    if (galleryHas(row.gallery, id)) return true;
    if (row.serviceGalleries && typeof row.serviceGalleries === "object" &&
        Object.values(row.serviceGalleries).some((gallery) => galleryHas(gallery, id))) return true;
    return [row.options, row.services, row.serviceLines].some((child) => child && savedGalleryHas(child, id));
}

async function paymentFile(db: Db, a: Viewer, id: string, expectedKey?: string): Promise<FileSource> {
    const payment = await db.payment.findFirst({
        where: { id, venueId: a.venueId, proposal: { venueId: a.venueId } },
        select: { imageUrl: true },
    });
    if (!payment || !canRead(a.permissions, { rules: [payments] })) return unavailable();
    const key = getKey(payment.imageUrl, a.venueId);
    if (expectedKey && expectedKey !== key) fail(409, "SOURCE_CHANGED", "O comprovante mudou no pagamento. Abra o pagamento para adicionar a versão atual.");
    return {
        kind: "PAYMENT_RECEIPT", id, key, version: fingerprint(key), rules: [payments], restricted: true,
        name: formattedName("Comprovante de pagamento", undefined, key),
    };
}

async function artworkFile(db: Db, a: Viewer, input: SourceInput): Promise<FileSource> {
    const artwork = await db.serviceArtwork.findFirst({
        where: { id: input.id, venueId: a.venueId, deletingAt: null },
        select: { objectKey: true, mimeType: true, uploadContext: true },
    });
    if (!artwork) return unavailable();
    const contextId = input.context ?? "catalog";
    const rules = [contextId === "catalog" ? ["EDIT_VENUE_SERVICES"] : ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]];
    if (!canRead(a.permissions, { rules })) return unavailable();
    if (contextId === "catalog" && artwork.uploadContext !== contextId) {
        const services = await db.service.findMany({
            where: { venueId: a.venueId, archivedAt: null }, select: { gallery: true },
        });
        if (!services.some(({ gallery }) => galleryHas(gallery, input.id))) return unavailable();
    }
    if (contextId !== "catalog") {
        const proposal = await db.proposal.findFirst({
            where: { id: contextId, venueId: a.venueId },
            select: {
                proposalServices: { select: { gallery: true } },
                optionSet: { select: { draft: true, published: true } },
                optionAcceptances: { select: { snapshot: true } },
                serviceRevisions: { select: { next: true } },
            },
        });
        if (!proposal || (artwork.uploadContext !== contextId &&
            ![proposal.proposalServices, proposal.optionSet?.draft, proposal.optionSet?.published,
                ...proposal.optionAcceptances.map(({ snapshot }) => snapshot),
                ...proposal.serviceRevisions.map(({ next }) => next)].some((value) => savedGalleryHas(value, input.id)))) return unavailable();
    }
    return {
        kind: "SERVICE_ARTWORK", id: input.id, contextId, key: artwork.objectKey, mime: artwork.mimeType,
        rules, restricted: false, name: formattedName("Arte do cardápio", artwork.mimeType, artwork.objectKey),
        version: fingerprint([artwork.objectKey, contextId]),
    };
}

export async function resolveSource(db: Db, a: Viewer, input: SourceInput): Promise<FileSource> {
    if (input.kind === "PAYMENT_RECEIPT") return paymentFile(db, a, input.id);
    if (input.kind === "PROPOSAL_DOCUMENT") {
        if (!canRead(a.permissions, { rules: [documents] })) return unavailable();
        const row = await db.document.findFirst({
            where: { id: input.id, proposal: { venueId: a.venueId } },
            select: { title: true, imageUrl: true, fileType: true, paymentId: true },
        });
        if (!row) return unavailable();
        const key = getKey(row.imageUrl, a.venueId);
        if (row.paymentId) return paymentFile(db, a, row.paymentId, key);
        const mime = row.fileType === "PDF" ? "application/pdf" : undefined;
        return {
            kind: input.kind, id: input.id, key, version: fingerprint(key), mime,
            rules: [documents], restricted: false, name: formattedName(row.title, mime, key),
        };
    }
    if (input.kind === "SERVICE_ARTWORK") return artworkFile(db, a, input);
    const task = taskRights([...a.permissions].join(","));
    if (!task.view) return unavailable();
    const row = await db.taskFile.findFirst({
        where: { id: input.id, task: { venueId: a.venueId }, ...(!task.money ? { receiptExpenseId: null } : {}) },
        select: { taskId: true, mime: true, name: true, receiptExpenseId: true },
    });
    if (!row) return unavailable();
    const restricted = row.receiptExpenseId !== null;
    return {
        kind: restricted ? "TASK_EXPENSE_RECEIPT" : "TASK_FILE",
        id: input.id, taskId: row.taskId, mime: row.mime, name: formattedName(row.name, row.mime, row.name),
        version: fingerprint(input.id), rules: restricted ? [tasks, expenses] : [tasks], restricted,
    };
}

export async function ownFileSource(db: Db, a: Viewer, asset: VenueDocumentAsset): Promise<FileSource> {
    const isContract = asset.kind === "GENERATED_CONTRACT";
    const rules = isContract ? [contract] : [];
    if (!canRead(a.permissions, { rules })) return unavailable();
    if (isContract && !await db.proposal.findFirst({
        where: { id: asset.contextId ?? "", venueId: a.venueId }, select: { id: true },
    })) return unavailable();
    if (!asset.objectKey) return unavailable();
    return {
        id: asset.id, kind: isContract ? "GENERATED_CONTRACT" : "DIRECT_UPLOAD", version: asset.sourceVersion,
        key: asset.objectKey, mime: asset.mime ?? undefined, size: asset.size ?? undefined,
        name: "Documento", restricted: isContract, rules,
    };
}

export async function readAsset(db: Db, a: Viewer, asset: VenueDocumentAsset) {
    if (asset.kind === "DIRECT_UPLOAD" || asset.kind === "GENERATED_CONTRACT") return ownFileSource(db, a, asset);
    const current = await resolveSource(db, a, {
        kind: asset.kind as SourceInput["kind"], id: asset.sourceId, context: asset.contextId ?? undefined,
    });
    if (current.version !== asset.sourceVersion) {
        fail(409, "SOURCE_CHANGED", "O arquivo mudou na origem. Abra o registro para adicionar a versão atual.");
    }
    return current;
}

function downloadHeaders(res: Response, name: string, mime: string, inline: boolean, size?: number) {
    const canPreview = imageMimes.has(mime) || mime === "application/pdf";
    res.set({
        "Content-Type": canPreview ? mime : "application/octet-stream",
        "Content-Disposition": `${inline && canPreview ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16))}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
    });
    if (size !== undefined) res.setHeader("Content-Length", String(size));
}

export async function downloadSource(db: Db, a: Viewer, source: FileSource, name: string, inline: boolean, res: Response) {
    if (source.taskId) {
        const file = await db.taskFile.findFirst({
            where: { id: source.id, taskId: source.taskId, task: { venueId: a.venueId },
                ...(!source.restricted ? { receiptExpenseId: null } : {}) },
            select: { bytes: true, mime: true },
        });
        if (!file) return unavailable();
        const bytes = Buffer.from(file.bytes);
        downloadHeaders(res, name, file.mime, inline, bytes.length);
        res.send(bytes);
        return;
    }
    if (!source.key) return unavailable();
    const object = await s3Client.send(new GetObjectCommand({ Bucket: process.env.AWS_BUCKET_NAME, Key: source.key }))
        .catch(() => fail(503, "DOWNLOAD_UNAVAILABLE", "Não foi possível baixar o arquivo agora. Tente novamente."));
    if (!(object.Body instanceof Readable)) return unavailable();
    downloadHeaders(res, name, object.ContentType ?? source.mime ?? "", inline, object.ContentLength);
    await pipeline(object.Body, res);
}
