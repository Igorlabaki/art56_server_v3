import { describe, expect, it } from "vitest";
import { VenueAccessError } from "../venue-access/policy";
import { createPermissionFunction, deletePermissionFunction, listPermissionFunctions, updatePermissionFunction } from "./manage";

type Row = { id: string; organizationId: string; name: string; permissions: string };

function memory(rights: string | null) {
    const rows: Row[] = [];
    let venueCalls = 0;
    const db = {
        userOrganization: {
            findUnique: async () => rights === null ? null : { userOrganizationPermission: { permissions: rights } },
        },
        userVenuePermission: {
            findMany: async () => { venueCalls += 1; return []; },
            update: async () => { venueCalls += 1; return {}; },
            delete: async () => { venueCalls += 1; return {}; },
        },
        permissionFunction: {
            findMany: async ({ where }: { where: { organizationId: string } }) =>
                rows.filter((row) => row.organizationId === where.organizationId).sort((a, b) => a.name.localeCompare(b.name)),
            findFirst: async ({ where }: { where: { id?: string; organizationId: string; name?: string; NOT?: { id: string } } }) =>
                rows.find((row) => row.organizationId === where.organizationId
                    && (where.id === undefined || row.id === where.id)
                    && (where.name === undefined || row.name === where.name)
                    && (where.NOT === undefined || row.id !== where.NOT.id)) ?? null,
            create: async ({ data }: { data: Omit<Row, "id"> }) => {
                const row = { id: `fn-${rows.length + 1}`, ...data };
                rows.push(row);
                return row;
            },
            update: async ({ where, data }: { where: { id: string }; data: Pick<Row, "name" | "permissions"> }) => {
                const row = rows.find((item) => item.id === where.id);
                if (!row) throw new Error("ausente");
                Object.assign(row, data);
                return row;
            },
            delete: async ({ where }: { where: { id: string } }) => {
                const index = rows.findIndex((item) => item.id === where.id);
                rows.splice(index, 1);
            },
        },
    };
    return { db: db as never, rows, venueCalls: () => venueCalls };
}

describe("cadastro da função", () => {
    it("sem EDIT_ORG_PERMISSIONS o write responde 403 e a leitura com VIEW lista", async () => {
        const viewer = memory("VIEW_ORG_PERMISSIONS");
        await expect(createPermissionFunction(viewer.db, "org", "ana", { name: "Recepcao", permissions: ["VIEW_VENUE_INFO"] }))
            .rejects.toMatchObject({ status: 403 });
        const editor = memory("EDIT_ORG_PERMISSIONS");
        await createPermissionFunction(editor.db, "org", "ana", { name: "Recepcao", permissions: ["VIEW_VENUE_INFO"] });
        await expect(listPermissionFunctions(editor.db, "org", "ana")).resolves.toEqual([
            { id: expect.any(String), name: "Recepcao", permissions: ["VIEW_VENUE_INFO"] },
        ]);
        viewer.rows.push({ id: "fn-view", organizationId: "org", name: "Recepcao", permissions: "VIEW_VENUE_INFO" });
        await expect(listPermissionFunctions(viewer.db, "org", "ana")).resolves.toEqual([
            { id: "fn-view", name: "Recepcao", permissions: ["VIEW_VENUE_INFO"] },
        ]);
    });

    it("nome repetido responde 409 e apagar não mexe no vínculo", async () => {
        const editor = memory("EDIT_ORG_PERMISSIONS");
        const created = await createPermissionFunction(editor.db, "org", "ana", { name: " Recepcao ", permissions: ["VIEW_VENUE_CALENDAR"] });
        await expect(createPermissionFunction(editor.db, "org", "ana", { name: "Recepcao", permissions: ["VIEW_VENUE_INFO"] }))
            .rejects.toBeInstanceOf(VenueAccessError);
        await expect(deletePermissionFunction(editor.db, "org", "ana", created.id)).resolves.toBeUndefined();
        expect(editor.venueCalls()).toBe(0);
        expect(editor.rows).toHaveLength(0);
    });

    it("função de outra organização não é editada", async () => {
        const editor = memory("EDIT_ORG_PERMISSIONS");
        const created = await createPermissionFunction(editor.db, "org", "ana", { name: "Recepcao", permissions: ["VIEW_VENUE_INFO"] });
        await expect(updatePermissionFunction(editor.db, "outra", "ana", created.id, { name: "Outra", permissions: ["VIEW_VENUE_INFO"] }))
            .rejects.toMatchObject({ status: 404 });
    });
});
