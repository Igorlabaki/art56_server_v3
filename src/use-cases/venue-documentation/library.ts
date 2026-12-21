import { randomUUID } from "node:crypto";
import type { VenueDocumentFolder, VenueDocumentItem, VenueDocumentAsset, Prisma } from "@prisma/client";
import { z } from "zod";
import { appendVenueAudit } from "../venue-audit/store";
import { canRead, readAsset, type FileSource } from "./sources";
import {
    audience, fail, folderInput, folderKey, folderPath, maxDepth, nameFields, nameSearch, preservesAudience,
    requireManage, requirePath, rights, unavailable, type Db, type Destination, type Viewer,
} from "./rules";

export const publicFolder = (folder: VenueDocumentFolder) => ({
    id: folder.id, name: folder.name, parentId: folder.parentId, revision: folder.revision,
    restricted: folder.restricted, createdAt: folder.createdAt,
});

export async function audit(db: Db, a: Viewer, action: string) {
    await appendVenueAudit(db, {
        venueId: a.venueId, actorId: a.actorId, category: "DOCUMENTATION", origin: "PANEL",
        action, resourceType: "DOCUMENTATION", resourceId: randomUUID(), changes: [],
    });
}

function canSeePath(a: Viewer, path: readonly VenueDocumentFolder[]) {
    const members = audience(path);
    return members === null || members.has(a.memberId);
}

async function activeMembers(db: Db, a: Viewer, ids?: string[]) {
    return db.userVenuePermission.findMany({
        where: { venueId: a.venueId, userOrganization: { organizationId: a.organizationId }, ...(ids ? { id: { in: ids } } : {}) },
        select: { id: true, permissions: true },
    });
}

export async function confirmAudience(db: Db, a: Viewer, path: VenueDocumentFolder[], sources: FileSource[]) {
    const members = requirePath(a, path);
    if (!sources.some((source) => source.rules.length)) return;
    if (!members && sources.some((source) => source.restricted)) {
        fail(409, "DESTINATION_INCOMPATIBLE", "Escolha uma pasta restrita para este arquivo.");
    }
    const people = await activeMembers(db, a, members ? [...members] : undefined);
    if (people.some(({ permissions }) => {
        const access = rights(permissions);
        return access.view && sources.some((source) => !canRead(access.permissions, source));
    })) fail(409, "DESTINATION_INCOMPATIBLE", "Esta pasta não tem acesso compatível com o arquivo. Escolha outra pasta ou crie uma pasta restrita.");
}

async function grants(db: Db, a: Viewer, input: z.infer<typeof folderInput>) {
    if (input.scope === "INHERIT") return [];
    const members = [...new Set([a.memberId, ...(input.memberIds ?? [])])];
    if (members.length > 1) requireManage(a);
    const active = await activeMembers(db, a, members);
    if (active.length !== members.length) fail(422, "INVALID_MEMBERS", "Escolha pessoas com acesso atual ao espaço.");
    return members;
}

export async function createFolder(db: Db, a: Viewer, input: z.infer<typeof folderInput>) {
    const parentId = input.parentId ?? null;
    const path = await folderPath(db, a.venueId, parentId);
    requirePath(a, path);
    if (path.length >= maxDepth) fail(409, "INVALID_FOLDER_MOVE", "Esta pasta já está no último nível disponível.");
    const fields = nameFields(input.name, 120);
    const parentKey = folderKey(parentId);
    const exists = await db.venueDocumentFolder.findFirst({
        where: { venueId: a.venueId, parentKey, nameKey: fields.nameKey, activeSlot: 1 }, select: { id: true },
    });
    if (exists) fail(409, "FOLDER_NAME_TAKEN", "Já existe uma pasta com esse nome aqui.");
    const folder = await db.venueDocumentFolder.create({ data: {
        venueId: a.venueId, parentId, parentKey, ...fields, createdBy: a.actorId,
        restricted: input.scope === "RESTRICTED", memberIds: await grants(db, a, input),
    } });
    await audit(db, a, "DOCUMENTATION_FOLDER_CREATED");
    return [...path, folder];
}

export async function destinationPath(db: Db, a: Viewer, destination: Destination) {
    return "newFolder" in destination
        ? createFolder(db, a, destination.newFolder)
        : folderPath(db, a.venueId, destination.folderId);
}

const folderOf = (path: VenueDocumentFolder[]) => path.at(-1)?.id ?? null;

export async function addItem(db: Db, a: Viewer, path: VenueDocumentFolder[], assetId: string, name: string, keepBoth: boolean) {
    const folderId = folderOf(path);
    const key = folderKey(folderId);
    const scope = { venueId: a.venueId, folderKey: key, activeSlot: 1 };
    const existing = await db.venueDocumentItem.findFirst({ where: { ...scope, assetId } });
    if (existing) return { id: existing.id, folderId, alreadyLinked: true };
    let fields = nameFields(name, 180);
    const originalName = fields.name;
    let suffix = 1;
    while (await db.venueDocumentItem.findFirst({ where: { ...scope, nameKey: fields.nameKey }, select: { id: true } })) {
        if (!keepBoth) fail(409, "FILE_NAME_TAKEN", "Já existe um arquivo com esse nome nesta pasta. Quer guardar os dois?");
        const extension = /\.[^.]{1,8}$/.exec(originalName)?.[0] ?? "";
        const label = ` (${++suffix})${extension}`;
        fields = nameFields(originalName.slice(0, Math.min(originalName.length - extension.length, 180 - label.length)) + label, 180);
    }
    const item = await db.venueDocumentItem.create({ data: {
        venueId: a.venueId, folderId, folderKey: key, assetId, ...fields, createdBy: a.actorId,
    } });
    await audit(db, a, "DOCUMENTATION_FILE_ADDED");
    return { id: item.id, folderId, alreadyLinked: false };
}

export async function loadItem(db: Db, a: Viewer, id: string, trash = false) {
    const item = await db.venueDocumentItem.findFirst({
        where: { id, venueId: a.venueId, activeSlot: trash ? null : 1 },
    });
    if (!item) return unavailable();
    const path = await folderPath(db, a.venueId, item.folderId, item.trashId ?? undefined);
    requirePath(a, path);
    const asset = await db.venueDocumentAsset.findFirst({ where: { id: item.assetId, venueId: a.venueId } });
    if (!asset) return unavailable();
    const source = await readAsset(db, a, asset);
    return { item, path, asset, source };
}

async function groupAssets(db: Db, a: Viewer, rows: VenueDocumentItem[]) {
    const assets = await db.venueDocumentAsset.findMany({
        where: { venueId: a.venueId, id: { in: [...new Set(rows.map(({ assetId }) => assetId))] } },
    });
    return new Map(assets.map((row) => [row.id, row]));
}

export async function presentItem(db: Db, a: Viewer, item: VenueDocumentItem, asset: VenueDocumentAsset | undefined, path: VenueDocumentFolder[]) {
    if (!asset || !canSeePath(a, path)) return null;
    try {
        const source = await readAsset(db, a, asset);
        const mime = source.mime ?? asset.mime;
        return {
            id: item.id, name: item.name, revision: item.revision, folderId: item.folderId, kind: source.kind,
            mime, format: fileFormat(mime, source.name, item.name), createdAt: item.createdAt, createdBy: item.createdBy, path: path.map(publicFolder),
        };
    } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 404 || status === 409) return null;
        throw error;
    }
}

function fileFormat(mime: string | null, sourceName: string, displayName: string) {
    const type = mime?.split(";")[0].trim().toLowerCase();
    if (type && type !== "application/octet-stream") {
        if (type === "application/pdf") return "pdf";
        if (type === "application/xml" || type === "text/xml") return "xml";
        return type.startsWith("image/") ? "image" : "other";
    }
    for (const name of [sourceName, displayName]) {
        if (/\.pdf$/i.test(name)) return "pdf";
        if (/\.xml$/i.test(name)) return "xml";
        if (/\.(jpe?g|png|webp|gif|avif|heic|heif|bmp|tiff?)$/i.test(name)) return "image";
    }
    return "other";
}

type Sort = "name" | "recent" | "oldest";
type SortRow = { nameKey: string; createdAt: Date; id: string };
type FileFilter = "pdf" | "image" | "xml" | "other";

function listingOrder(sort: Sort) {
    const key = sort === "name" ? "nameKey" : "createdAt";
    const direction = sort === "recent" ? "desc" : "asc";
    const orderBy = (key === "nameKey" ? [{ nameKey: direction }, { id: direction }] :
        [{ createdAt: direction }, { id: direction }]) satisfies Prisma.VenueDocumentItemOrderByWithRelationInput[];
    return {
        orderBy,
        after(row: SortRow) {
            const compare = direction === "desc" ? "lt" : "gt";
            const field = key === "nameKey" ? { nameKey: { [compare]: row.nameKey } } : { createdAt: { [compare]: row.createdAt } };
            const equal = key === "nameKey" ? { nameKey: row.nameKey } : { createdAt: row.createdAt };
            return { OR: [field, { ...equal, id: { [compare]: row.id } }] };
        },
    };
}

async function* listBatches<Row extends SortRow>(fetch: (after: SortRow | null) => Promise<Row[]>, after: SortRow | null = null) {
    while (true) {
        const rows = await fetch(after);
        if (rows.length) yield rows;
        if (rows.length < 75) return;
        after = rows[rows.length - 1];
    }
}

async function* readableItems(db: Db, a: Viewer, where: Prisma.VenueDocumentItemWhereInput,
    path: VenueDocumentFolder[], sort: Sort, cursor?: string) {
    const order = listingOrder(sort);
    const paths = new Map<string | null, Promise<VenueDocumentFolder[] | undefined>>([[folderOf(path), Promise.resolve(path)]]);

    function itemPath(row: VenueDocumentItem) {
        const cached = paths.get(row.folderId);
        if (cached) return cached;
        const found = folderPath(db, a.venueId, row.folderId).catch((error: unknown) => {
            if ((error as { status?: number }).status !== 404) throw error;
            return undefined;
        });
        paths.set(row.folderId, found);
        return found;
    }

    const previous = cursor ? await db.venueDocumentItem.findFirst({ where: { ...where, id: cursor } }) : null;
    if (cursor && !previous) unavailable();
    if (previous) {
        const previousPath = await itemPath(previous);
        const assets = await groupAssets(db, a, [previous]);
        if (!previousPath || !await presentItem(db, a, previous, assets.get(previous.assetId), previousPath)) unavailable();
    }
    for await (const rows of listBatches((after) => db.venueDocumentItem.findMany({
        where: { AND: [where, ...(after ? [order.after(after)] : [])] }, orderBy: order.orderBy, take: 75,
    }), previous)) {
        const assets = await groupAssets(db, a, rows);
        for (let offset = 0; offset < rows.length; offset += 8) {
            const visible = await Promise.all(rows.slice(offset, offset + 8).map(async (row) => {
                const asset = assets.get(row.assetId);
                const rowPath = asset && await itemPath(row);
                return rowPath ? presentItem(db, a, row, asset, rowPath) : null;
            }));
            for (const item of visible) if (item) yield item;
        }
    }
}

export async function entries(db: Db, a: Viewer, folderId: string | null, q: string, cursor?: string,
    sort: Sort = "name", format?: FileFilter) {
    const path = await folderPath(db, a.venueId, folderId);
    requirePath(a, path);
    const where: Prisma.VenueDocumentItemWhereInput = {
        venueId: a.venueId, activeSlot: 1, ...(q ? nameSearch(q) : { folderKey: folderKey(folderId) }),
    };
    const page: Array<NonNullable<Awaited<ReturnType<typeof presentItem>>>> = [];
    let nextCursor: string | null = null;
    for await (const item of readableItems(db, a, where, path, sort, cursor)) {
        if (format && item.format !== format) continue;
        if (page.length === 50) {
            nextCursor = page[49].id;
            break;
        }
        page.push(item);
    }
    const authors = await db.user.findMany({
        where: { id: { in: [...new Set(page.map(({ createdBy }) => createdBy))] } },
        select: { id: true, username: true },
    });
    const names = new Map(authors.map((row) => [row.id, row.username]));
    return {
        items: page.map(({ createdBy, ...item }) => ({ ...item, author: names.get(createdBy) ?? "Pessoa removida" })),
        breadcrumbs: path.map(publicFolder), nextCursor,
        capabilities: { edit: a.edit, manage: a.manage },
    };
}

async function* readableFolders(db: Db, a: Viewer, parentId: string | null, path: VenueDocumentFolder[],
    sort: Sort, q: string, cursor?: string) {
    requirePath(a, path);
    const scope: Prisma.VenueDocumentFolderWhereInput = { venueId: a.venueId, activeSlot: 1, parentId, ...nameSearch(q) };
    const previous = cursor ? await db.venueDocumentFolder.findFirst({ where: { ...scope, id: cursor } }) : null;
    if (cursor && !previous) unavailable();
    if (previous) requirePath(a, [...path, previous]);
    const order = listingOrder(sort);
    for await (const rows of listBatches((after) => db.venueDocumentFolder.findMany({
        where: { AND: [scope, ...(after ? [order.after(after)] : [])] }, orderBy: order.orderBy, take: 75,
    }), previous)) {
        for (const row of rows) if (canSeePath(a, [...path, row])) yield row;
    }
}

export async function visibleChildren(db: Db, a: Viewer, parentId: string | null, path: VenueDocumentFolder[],
    cursor?: string, sort: Sort = "name", q = "") {
    const folders: ReturnType<typeof publicFolder>[] = [];
    for await (const folder of readableFolders(db, a, parentId, path, sort, q, cursor)) {
        if (folders.length === 50) return { folders, nextCursor: folders[49].id };
        folders.push(publicFolder(folder));
    }
    return { folders, nextCursor: null };
}

export async function documentationSummary(db: Db, a: Viewer, folderId: string | null) {
    const path = await folderPath(db, a.venueId, folderId);
    requirePath(a, path);
    let folders = 0;
    let restrictedFolders = 0;
    let files = 0;
    for await (const folder of readableFolders(db, a, folderId, path, "name", "")) {
        folders++;
        if (folder.restricted) restrictedFolders++;
    }
    for await (const _item of readableItems(db, a, { venueId: a.venueId, folderKey: folderKey(folderId), activeSlot: 1 }, path, "name")) files++;
    return { folders, files, restrictedFolders };
}

async function subtree(db: Db, a: Viewer, head: string, trashId?: string) {
    const folders: VenueDocumentFolder[] = [];
    let parents = [head];
    while (parents.length) {
        const children = await db.venueDocumentFolder.findMany({
            where: { venueId: a.venueId, parentId: { in: parents }, ...(trashId ? { trashId } : { activeSlot: 1 }) },
        });
        parents = children.map(({ id }) => id);
        folders.push(...children);
    }
    return folders;
}

export async function folderImpact(db: Db, a: Viewer, id: string) {
    requirePath(a, await folderPath(db, a.venueId, id));
    const children = await subtree(db, a, id);
    const paths = new Map<string | null, VenueDocumentFolder[]>();
    for (const candidate of [id, ...children.map((row) => row.id)]) {
        const path = await folderPath(db, a.venueId, candidate);
        requirePath(a, path);
        paths.set(candidate, path);
    }
    const items = await db.venueDocumentItem.findMany({
        where: { venueId: a.venueId, folderId: { in: [id, ...children.map(({ id: childId }) => childId)] }, activeSlot: 1 },
    });
    const assets = await groupAssets(db, a, items);
    let files = 0;
    for (const item of items) {
        if (await presentItem(db, a, item, assets.get(item.assetId), paths.get(item.folderId) ?? [])) files++;
    }
    return { folders: children.length, files };
}

export async function patchFolder(db: Db, a: Viewer, id: string, input: {
    revision: number; name?: string; parentId?: string | null; scope?: "INHERIT" | "RESTRICTED"; memberIds?: string[];
}) {
    const previous = await folderPath(db, a.venueId, id);
    const oldAudience = requirePath(a, previous);
    const folder = previous.at(-1)!;
    if (folder.revision !== input.revision) fail(409, "DESTINATION_CHANGED", "A pasta mudou. Atualize e tente novamente.");
    const parentId = input.parentId === undefined ? folder.parentId : input.parentId;
    const destination = await folderPath(db, a.venueId, parentId);
    requirePath(a, destination);
    const descendants = await subtree(db, a, folder.id);
    if (destination.some((candidate) => candidate.id === id)) fail(409, "INVALID_FOLDER_MOVE", "Escolha outro destino para esta pasta.");
    const heights = new Map<string, number>([[folder.id, 1]]);
    for (const child of descendants) heights.set(child.id, (heights.get(child.parentId!) ?? 0) + 1);
    if (destination.length + Math.max(...heights.values()) > maxDepth) fail(409, "INVALID_FOLDER_MOVE", "O destino excede o limite de subpastas.");
    const audienceChange = input.scope !== undefined;
    if (audienceChange) requireManage(a);
    const updated = {
        ...folder, ...nameFields(input.name ?? folder.name, 120), parentId, parentKey: folderKey(parentId),
        restricted: audienceChange ? input.scope === "RESTRICTED" : folder.restricted,
        memberIds: audienceChange ? await grants(db, a, { name: folder.name, scope: input.scope!, memberIds: input.memberIds }) : folder.memberIds,
    };
    const newAudience = requirePath(a, [...destination, updated]);
    if (parentId !== folder.parentId && !preservesAudience(oldAudience, newAudience)) {
        fail(409, "AUDIENCE_WOULD_EXPAND", "Esse destino daria acesso à pasta para mais pessoas. Escolha outro destino.");
    }
    if (audienceChange && !preservesAudience(oldAudience, newAudience)) {
        const affected = await db.venueDocumentItem.findMany({
            where: { venueId: a.venueId, folderId: { in: [id, ...descendants.map((entry) => entry.id)] }, activeSlot: 1 },
        });
        const assets = await groupAssets(db, a, affected);
        for (const row of affected) {
            const asset = assets.get(row.assetId);
            if (!asset) return unavailable();
            const oldPath = await folderPath(db, a.venueId, row.folderId);
            const nextPath = [...destination, updated, ...oldPath.slice(oldPath.findIndex((entry) => entry.id === id) + 1)];
            await confirmAudience(db, a, nextPath, [await readAsset(db, a, asset)]);
        }
    }
    const saved = await db.venueDocumentFolder.update({
        where: { id }, data: {
            parentId, parentKey: updated.parentKey, name: updated.name, nameKey: updated.nameKey,
            restricted: updated.restricted, memberIds: updated.memberIds as Prisma.InputJsonValue, revision: { increment: 1 },
        },
    });
    await audit(db, a, "DOCUMENTATION_FOLDER_UPDATED");
    return publicFolder(saved);
}

export async function patchItem(db: Db, a: Viewer, id: string, input: { revision: number; name?: string; folderId?: string | null }) {
    const { item, path, source } = await loadItem(db, a, id);
    if (item.revision !== input.revision) fail(409, "DESTINATION_CHANGED", "O arquivo mudou. Atualize e tente novamente.");
    const folderId = input.folderId === undefined ? item.folderId : input.folderId;
    if (folderId !== item.folderId) {
        const destination = await folderPath(db, a.venueId, folderId);
        if (!preservesAudience(audience(path), requirePath(a, destination))) {
            fail(409, "AUDIENCE_WOULD_EXPAND", "Esse destino daria acesso ao arquivo para mais pessoas. Escolha outro destino.");
        }
        await confirmAudience(db, a, destination, [source]);
    }
    const saved = await db.venueDocumentItem.update({ where: { id }, data: {
        folderId, folderKey: folderKey(folderId), ...nameFields(input.name ?? item.name, 180), revision: { increment: 1 },
    } });
    await audit(db, a, "DOCUMENTATION_FILE_UPDATED");
    return { id: saved.id, folderId: saved.folderId };
}

export async function trashFolder(db: Db, a: Viewer, id: string) {
    requirePath(a, await folderPath(db, a.venueId, id));
    const children = await subtree(db, a, id);
    const ids = [id, ...children.map((child) => child.id)];
    for (const child of children) requirePath(a, await folderPath(db, a.venueId, child.id));
    const data = { activeSlot: null, deletedAt: new Date(), trashId: id, revision: { increment: 1 } };
    await db.venueDocumentItem.updateMany({ where: { venueId: a.venueId, folderId: { in: ids }, activeSlot: 1 }, data });
    await db.venueDocumentFolder.updateMany({ where: { venueId: a.venueId, id: { in: ids }, activeSlot: 1 }, data });
    await audit(db, a, "DOCUMENTATION_FOLDER_TRASHED");
}

export async function trashItem(db: Db, a: Viewer, id: string) {
    await loadItem(db, a, id);
    await db.venueDocumentItem.update({ where: { id }, data: {
        activeSlot: null, trashId: id, deletedAt: new Date(), revision: { increment: 1 },
    } });
    await audit(db, a, "DOCUMENTATION_FILE_TRASHED");
}

export async function listTrash(db: Db, a: Viewer, cursor?: string) {
    const [folders, items] = await Promise.all([
        db.venueDocumentFolder.findMany({ where: { venueId: a.venueId, activeSlot: null }, orderBy: [{ deletedAt: "desc" }, { id: "desc" }] }),
        db.venueDocumentItem.findMany({ where: { venueId: a.venueId, activeSlot: null }, orderBy: [{ deletedAt: "desc" }, { id: "desc" }] }),
    ]);
    const assets = await groupAssets(db, a, items);
    const result: { id: string; name: string; type: "folder" | "file"; deletedAt: Date | null; path: ReturnType<typeof publicFolder>[] }[] = [];
    for (const folder of folders) {
        if (folder.trashId !== folder.id) continue;
        const path = await folderPath(db, a.venueId, folder.id, folder.id).catch(() => null);
        if (path && canSeePath(a, path)) {
            result.push({ id: folder.id, name: folder.name, type: "folder", deletedAt: folder.deletedAt, path: path.map(publicFolder) });
        }
    }
    for (const item of items) {
        if (item.trashId !== item.id) continue;
        const path = await folderPath(db, a.venueId, item.folderId, item.trashId ?? undefined).catch(() => null);
        if (!path) continue;
        const presented = await presentItem(db, a, item, assets.get(item.assetId), path);
        if (presented) result.push({
            id: item.id, name: item.name, type: "file", deletedAt: item.deletedAt, path: path.map(publicFolder),
        });
    }
    result.sort((left, right) => {
        const delta = (right.deletedAt?.getTime() ?? 0) - (left.deletedAt?.getTime() ?? 0);
        return delta || right.id.localeCompare(left.id);
    });
    const start = cursor ? result.findIndex((entry) => entry.id === cursor) + 1 : 0;
    if (cursor && start === 0) return unavailable();
    const page = result.slice(Math.max(start, 0), Math.max(start, 0) + 50);
    return { entries: page, nextCursor: start + page.length < result.length ? page.at(-1)?.id ?? null : null };
}

export async function restore(db: Db, a: Viewer, id: string, input: { folderId?: string | null; name?: string; skipUnavailable?: boolean }) {
    const head = await db.venueDocumentFolder.findFirst({ where: { id, venueId: a.venueId, trashId: id } });
    const data = { activeSlot: 1, deletedAt: null, trashId: null, revision: { increment: 1 } };
    if (!head) {
        const { item, path, source } = await loadItem(db, a, id, true);
        if (item.trashId !== id) return unavailable();
        const folderId = input.folderId === undefined ? item.folderId : input.folderId;
        const destination = await folderPath(db, a.venueId, folderId);
        if (!preservesAudience(audience(path), requirePath(a, destination))) fail(409, "AUDIENCE_WOULD_EXPAND", "Escolha um destino com o mesmo acesso.");
        await confirmAudience(db, a, destination, [source]);
        const fields = nameFields(input.name ?? item.name, 180);
        if (await db.venueDocumentItem.findFirst({
            where: { venueId: a.venueId, folderKey: folderKey(folderId), activeSlot: 1, nameKey: fields.nameKey }, select: { id: true },
        })) fail(409, "RESTORE_NAME_TAKEN", "Já existe um item com esse nome no destino. Escolha outro nome ou outra pasta.");
        await db.venueDocumentItem.update({ where: { id }, data: {
            ...data, folderId, folderKey: folderKey(folderId), ...fields,
        } });
    } else {
        const previous = await folderPath(db, a.venueId, id, id);
        const oldAudience = requirePath(a, previous);
        const parentId = input.folderId === undefined ? head.parentId : input.folderId;
        const destination = await folderPath(db, a.venueId, parentId);
        const next = requirePath(a, [...destination, head]);
        if (!preservesAudience(oldAudience, next)) fail(409, "AUDIENCE_WOULD_EXPAND", "Escolha um destino com o mesmo acesso.");
        const children = await subtree(db, a, id, id);
        const returning = [head, ...children];
        const heights = new Map([[id, 1]]);
        for (const child of children) heights.set(child.id, (heights.get(child.parentId!) ?? 0) + 1);
        if (destination.length + Math.max(...heights.values()) > maxDepth) {
            fail(409, "INVALID_FOLDER_MOVE", "O destino excede o limite de subpastas.");
        }
        for (const child of children) requirePath(a, await folderPath(db, a.venueId, child.id, id));
        const rows = await db.venueDocumentItem.findMany({ where: { venueId: a.venueId, trashId: id } });
        const assets = await groupAssets(db, a, rows);
        const restorable: string[] = [];
        const skipped: string[] = [];
        for (const row of rows) {
            const asset = assets.get(row.assetId);
            try {
                if (!asset) unavailable();
                const oldPath = await folderPath(db, a.venueId, row.folderId, id);
                await confirmAudience(db, a, [...destination, ...oldPath.slice(previous.length - 1)], [await readAsset(db, a, asset!)]);
                restorable.push(row.id);
            } catch (error) {
                if (![404, 409].includes((error as { status?: number }).status ?? 0)) throw error;
                skipped.push(row.id);
            }
        }
        if (skipped.length && !input.skipUnavailable) {
            fail(409, "SOURCE_UNAVAILABLE", "Alguns arquivos não podem mais ser restaurados. Você pode restaurar os itens disponíveis.");
        }
        const fields = nameFields(input.name ?? head.name, 120);
        if (await db.venueDocumentFolder.findFirst({
            where: { venueId: a.venueId, parentKey: folderKey(parentId), activeSlot: 1, nameKey: fields.nameKey }, select: { id: true },
        })) fail(409, "RESTORE_NAME_TAKEN", "Já existe um item com esse nome no destino. Escolha outro nome ou outra pasta.");
        await db.venueDocumentFolder.update({ where: { id }, data: {
            ...data, parentId, parentKey: folderKey(parentId), ...fields,
        } });
        await db.venueDocumentFolder.updateMany({ where: { venueId: a.venueId, id: { in: returning.slice(1).map((row) => row.id) } }, data });
        await db.venueDocumentItem.updateMany({ where: { venueId: a.venueId, id: { in: restorable } }, data });
        for (const itemId of skipped) await db.venueDocumentItem.update({ where: { id: itemId }, data: { trashId: itemId } });
    }
    await audit(db, a, "DOCUMENTATION_RESTORED");
}
