import type { Prisma, PrismaClient } from "@prisma/client";
import { normalizeFunctionName, normalizeFunctionPermissions } from "./catalog";
import {
    VenueAccessError, requireOrganizationRights, venueAccessNotFound, venuePermissions,
} from "../venue-access/policy";

type Row = { id: string; organizationId: string; name: string; permissions: string };
type FunctionTable = {
    findMany(args: { where: { organizationId: string }; orderBy?: { name: "asc" } }): Promise<Row[]>;
    findFirst(args: { where: { id?: string; organizationId: string; name?: string; NOT?: { id: string } } }): Promise<Row | null>;
    create(args: { data: { organizationId: string; name: string; permissions: string } }): Promise<Row>;
    update(args: { where: { id: string }; data: { name: string; permissions: string } }): Promise<Row>;
    delete(args: { where: { id: string } }): Promise<unknown>;
};
type FunctionStore = Prisma.TransactionClient & { permissionFunction: FunctionTable };

function present(row: Row) {
    return { id: row.id, name: row.name, permissions: [...venuePermissions(row.permissions)] };
}

async function requireEdit(db: FunctionStore, organizationId: string, actor: string) {
    await requireOrganizationRights(db, organizationId, actor, "edit");
}

export async function listPermissionFunctions(db: FunctionStore, organizationId: string, actor: string) {
    await requireOrganizationRights(db, organizationId, actor, "read");
    const rows = await db.permissionFunction.findMany({
        where: { organizationId }, orderBy: { name: "asc" },
    });
    return rows.map(present);
}

export async function createPermissionFunction(
    db: FunctionStore, organizationId: string, actor: string, input: { name: string; permissions: string[] },
) {
    await requireEdit(db, organizationId, actor);
    const name = normalizeFunctionName(input.name);
    const permissions = normalizeFunctionPermissions(input.permissions);
    const duplicate = await db.permissionFunction.findFirst({ where: { organizationId, name } });
    if (duplicate) throw new VenueAccessError(409, "PERMISSION_FUNCTION_CONFLICT", "Já existe uma função com esse nome.");
    const row = await db.permissionFunction.create({
        data: { organizationId, name, permissions: permissions.join(",") },
    });
    return present(row);
}

export async function updatePermissionFunction(
    db: FunctionStore, organizationId: string, actor: string, id: string, input: { name: string; permissions: string[] },
) {
    await requireEdit(db, organizationId, actor);
    const current = await db.permissionFunction.findFirst({ where: { id, organizationId } });
    if (!current) throw venueAccessNotFound();
    const name = normalizeFunctionName(input.name);
    const permissions = normalizeFunctionPermissions(input.permissions);
    const duplicate = await db.permissionFunction.findFirst({ where: { organizationId, name, NOT: { id } } });
    if (duplicate) throw new VenueAccessError(409, "PERMISSION_FUNCTION_CONFLICT", "Já existe uma função com esse nome.");
    const row = await db.permissionFunction.update({
        where: { id }, data: { name, permissions: permissions.join(",") },
    });
    return present(row);
}

export async function deletePermissionFunction(db: FunctionStore, organizationId: string, actor: string, id: string) {
    await requireEdit(db, organizationId, actor);
    const current = await db.permissionFunction.findFirst({ where: { id, organizationId } });
    if (!current) throw venueAccessNotFound();
    await db.permissionFunction.delete({ where: { id } });
}

export function runPermissionFunction<T>(db: PrismaClient, work: (tx: FunctionStore) => Promise<T>) {
    return db.$transaction((tx) => work(tx as FunctionStore));
}
