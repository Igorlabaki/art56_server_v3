import { createHash } from "node:crypto";
import type { Prisma, VenueDocumentFolder } from "@prisma/client";
import { z } from "zod";
import { VenueAccessError, venuePermissions } from "../venue-access/policy";

export const viewDocumentation = "VIEW_VENUE_DOCUMENTATION";
export const editDocumentation = "EDIT_VENUE_DOCUMENTATION";
export const manageDocumentation = "MANAGE_VENUE_DOCUMENTATION";
export const uploadLimit = 4_000_000;
export const maxDepth = 12;
export const rootKey = "root";
export const sourceKinds = [
    "PROPOSAL_DOCUMENT", "PAYMENT_RECEIPT", "TASK_FILE", "TASK_EXPENSE_RECEIPT", "SERVICE_ARTWORK",
] as const;
export const identifier = z.string().min(1).max(191);
export const sourceInput = z.object({
    kind: z.enum(sourceKinds), id: identifier, context: identifier.optional(),
    version: z.string().length(64).optional(),
    label: z.string().max(180).optional(),
}).strict();
export type SourceInput = z.infer<typeof sourceInput>;
export const folderInput = z.object({
    parentId: identifier.nullish(), name: z.string().max(500),
    scope: z.enum(["INHERIT", "RESTRICTED"]).default("INHERIT"),
    memberIds: z.array(identifier).max(100).optional(),
}).strict();
export const destinationInput = z.union([
    z.object({ folderId: identifier.nullable() }).strict(),
    z.object({ newFolder: folderInput }).strict(),
]);
export type Destination = z.infer<typeof destinationInput>;
export type Db = Prisma.TransactionClient;

export function fail(status: number, code: string, message: string): never {
    throw new VenueAccessError(status, code, message);
}

export const unavailable = () => fail(404, "RESOURCE_UNAVAILABLE", "Este conteúdo não está disponível.");

export function rights(csv: string) {
    const permissions = venuePermissions(csv);
    const manage = permissions.has(manageDocumentation);
    const edit = manage || permissions.has(editDocumentation);
    return { view: edit || permissions.has(viewDocumentation), edit, manage, permissions };
}

export type Viewer = Awaited<ReturnType<typeof getViewer>>;

export async function getViewer(db: Db, venueId: string, actorId: string) {
    const venue = await db.venue.findUnique({ where: { id: venueId }, select: { organizationId: true } });
    if (!venue) return unavailable();
    const member = await db.userVenuePermission.findFirst({
        where: { venueId, userOrganization: { userId: actorId, organizationId: venue.organizationId } },
        select: { id: true, permissions: true },
    });
    if (!member) return unavailable();
    const access = rights(member.permissions);
    if (!access.view) return unavailable();
    return { ...access, venueId, actorId, memberId: member.id, organizationId: venue.organizationId };
}

export function requireEdit(a: Viewer) {
    if (!a.edit) fail(403, "WRITE_DENIED", "Você não pode adicionar ou organizar arquivos nesta pasta.");
}

export function requireManage(a: Viewer) {
    if (!a.manage) fail(403, "WRITE_DENIED", "Você não pode gerenciar esta pasta.");
}

export function nameFields(raw: string, limit: 120 | 180) {
    const name = raw.normalize("NFC").trim();
    if (!name || name.length > limit || /[\u0000-\u001f\u007f/\\]/u.test(name) || name === "." || name === "..") {
        fail(422, "INVALID_NAME", limit === 120
            ? "Dê um nome à pasta com até 120 caracteres e sem barras ou caracteres de controle."
            : "Use um nome de arquivo com até 180 caracteres e sem barras ou caracteres de controle.");
    }
    return { name, nameKey: name.toLowerCase() };
}

export function nameSearch(q: string): Prisma.VenueDocumentItemWhereInput {
    const terms = q.normalize("NFC").toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return {};
    return {
        AND: terms.map((term) => ({
            OR: [{ nameKey: { startsWith: term } }, { nameKey: { contains: ` ${term}` } }],
        })),
    };
}

export function fingerprint(value: unknown) {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function folderKey(id: string | null | undefined) {
    return id ? `folder:${id}` : rootKey;
}

export function audience(path: readonly VenueDocumentFolder[]): Set<string> | null {
    let members: Set<string> | null = null;
    for (const folder of path) {
        if (!folder.restricted) continue;
        const grant = new Set(Array.isArray(folder.memberIds) ? folder.memberIds.filter((id): id is string => typeof id === "string") : []);
        const previous: string[] = members ? Array.from(members) : Array.from(grant);
        members = new Set(previous.filter((id) => grant.has(id)));
    }
    return members;
}

export function preservesAudience(previous: Set<string> | null, next: Set<string> | null) {
    return previous === null || (next !== null && [...next].every((id) => previous.has(id)));
}

export async function folderPath(db: Db, venueId: string, start: string | null, trashId?: string) {
    const path: VenueDocumentFolder[] = [];
    let id = start;
    while (id) {
        if (path.length >= maxDepth || path.some((folder) => folder.id === id)) return unavailable();
        const folder: VenueDocumentFolder | null = await db.venueDocumentFolder.findFirst({
            where: { id, venueId, OR: [{ activeSlot: 1 }, ...(trashId ? [{ trashId }] : [])] },
        });
        if (!folder) return unavailable();
        path.unshift(folder);
        id = folder.parentId;
    }
    return path;
}

export function requirePath(a: Viewer, path: readonly VenueDocumentFolder[]) {
    const restriction = audience(path);
    if (restriction && !restriction.has(a.memberId)) unavailable();
    return restriction;
}

export async function lockVenue(db: Db, venueId: string) {
    const rows = await db.$queryRaw<Array<{ id: string }>>`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
    if (!rows.length) unavailable();
}
