import { describe, expect, it } from "vitest";
import { applyPermissionFunction } from "./apply";
import { listVenueAccess } from "../venue-access/manage";

type Membership = {
    id: string;
    userId: string;
    organizationId: string;
    user: { username: string };
    userOrganizationPermission: { permissions: string } | null;
};

type AccessRow = {
    id: string;
    venueId: string;
    userOrganizationId: string;
    permissions: string;
    role: string | null;
    accessRevision: number;
    userOrganization: Membership;
};

function memory() {
    const memberships: Membership[] = [];
    const access: AccessRow[] = [];
    const functions: { id: string; organizationId: string; name: string; permissions: string }[] = [];
    const audits: unknown[] = [];
    const matches = (row: AccessRow, where: Record<string, any>) => {
        if (where.id && row.id !== where.id) return false;
        if (where.venueId && row.venueId !== where.venueId) return false;
        if (where.userOrganizationId?.not && row.userOrganizationId === where.userOrganizationId.not) return false;
        const org = where.userOrganization;
        if (org?.organizationId && row.userOrganization.organizationId !== org.organizationId) return false;
        if (org?.userId && row.userOrganization.userId !== org.userId) return false;
        return true;
    };
    const db = {
        $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
        $queryRaw: async () => [{ id: "org" }],
        venue: {
            findUnique: async () => ({ id: "house", name: "Casa", organizationId: "org" }),
        },
        contact: {
            findMany: async () => [],
        },
        permissionFunction: {
            findFirst: async ({ where }: { where: { id: string; organizationId: string } }) =>
                functions.find((row) => row.id === where.id && row.organizationId === where.organizationId) ?? null,
        },
        userOrganization: {
            findUnique: async ({ where }: { where: { userId_organizationId: { userId: string; organizationId: string } } }) =>
                memberships.find((row) => row.userId === where.userId_organizationId.userId && row.organizationId === where.userId_organizationId.organizationId) ?? null,
        },
        userVenuePermission: {
            findFirst: async ({ where }: { where: Record<string, any> }) => access.find((row) => matches(row, where)) ?? null,
            findMany: async ({ where }: { where: Record<string, any> }) => access.filter((row) => matches(row, where)),
            create: async ({ data }: { data: any }) => {
                const link = data.userOrganization.connect.userId_organizationId;
                const membership = memberships.find((row) => row.userId === link.userId && row.organizationId === link.organizationId);
                if (!membership) throw new Error("sem vinculo");
                const row: AccessRow = {
                    id: `access-${access.length + 1}`, venueId: data.venue.connect.id, userOrganizationId: membership.id,
                    permissions: data.permissions, role: data.role ?? null, accessRevision: 0, userOrganization: membership,
                };
                access.push(row);
                return row;
            },
            update: async ({ where, data }: { where: { id: string }; data: { permissions: string; role?: string; accessRevision: { increment: number } } }) => {
                const row = access.find((item) => item.id === where.id);
                if (!row) throw new Error("ausente");
                row.permissions = data.permissions;
                if (data.role !== undefined) row.role = data.role;
                row.accessRevision += data.accessRevision.increment;
                return row;
            },
        },
        venueAccessAudit: {
            create: async ({ data }: { data: unknown }) => { audits.push(data); return data; },
        },
    };
    return { db: db as never, memberships, access, functions, audits };
}

function member(id: string, userId: string, orgPermissions: string | null): Membership {
    return {
        id, userId, organizationId: "org", user: { username: userId },
        userOrganizationPermission: orgPermissions === null ? null : { permissions: orgPermissions },
    };
}

describe("aplicar função", () => {
    it.each([null, "admin"])("mostra na lista a função aplicada a um acesso com papel %s", async (role) => {
        const store = memory();
        const manager = member("manager-link", "gestor", "EDIT_ORG_PERMISSIONS");
        const person = member("user-link", "pessoa", null);
        store.memberships.push(manager, person);
        store.access.push({
            id: "manager-row", venueId: "house", userOrganizationId: manager.id,
            permissions: "MANAGE_VENUE_ACCESS,VIEW_VENUE_INFO", role: null, accessRevision: 0,
            userOrganization: manager,
        }, {
            id: "user-row", venueId: "house", userOrganizationId: person.id,
            permissions: "VIEW_VENUE_INFO", role, accessRevision: 0,
            userOrganization: person,
        });
        store.functions.push({ id: "fn-1", organizationId: "org", name: "Recepção", permissions: "VIEW_VENUE_INFO" });

        await applyPermissionFunction(store.db, {
            venueId: "house", userId: person.userId, actor: manager.userId, functionId: "fn-1", mode: "venue",
            expectedRevision: '"user-row:0"',
        });
        const list = () => listVenueAccess(store.db, "house", manager.userId, { limit: 25 });
        await expect(list()).resolves.toMatchObject({
            venue: { organizationId: "org" },
            canCreateFunctions: true,
            canViewFunctions: true,
            users: [
                { userId: manager.userId, role: null, canEdit: false },
                { userId: person.userId, role: "Recepção", canEdit: true, permissions: ["VIEW_VENUE_INFO"] },
            ],
        });

        manager.userOrganizationPermission = { permissions: "VIEW_ORG_PERMISSIONS" };
        await expect(list()).resolves.toMatchObject({ canCreateFunctions: false, canViewFunctions: true });
        manager.userOrganizationPermission = null;
        await expect(list()).resolves.toMatchObject({ canCreateFunctions: false, canViewFunctions: false });
    });

    it("no modo organização o CSV fica igual às chaves da função", async () => {
        const store = memory();
        store.memberships.push(member("admin-link", "admin", "EDIT_ORG_PERMISSIONS"), member("user-link", "pessoa", null));
        store.access.push({
            id: "row-1", venueId: "house", userOrganizationId: "user-link", permissions: "VIEW_VENUE_SITES",
            role: null, accessRevision: 0, userOrganization: store.memberships[1],
        });
        store.functions.push({ id: "fn-1", organizationId: "org", name: "Recepcao", permissions: "VIEW_VENUE_INFO,CONFIRM_PROPOSAL_ATTENDANCE_LIST" });
        const saved = await applyPermissionFunction(store.db, {
            venueId: "house", userId: "pessoa", actor: "admin", functionId: "fn-1", mode: "organization",
        });
        expect(saved.user?.permissions.sort()).toEqual(["CONFIRM_PROPOSAL_ATTENDANCE_LIST", "VIEW_VENUE_INFO"]);
        expect(store.access[0].role).toBe("Recepcao");
        expect(saved.omitted).toEqual([]);
    });

    it("no modo casa omite chave fora da delegação e mantém a que o autor não delega", async () => {
        const store = memory();
        store.memberships.push(
            member("manager-link", "gestor", null),
            member("user-link", "pessoa", null),
        );
        store.access.push(
            {
                id: "manager-row", venueId: "house", userOrganizationId: "manager-link",
                permissions: "MANAGE_VENUE_ACCESS,VIEW_VENUE_CALENDAR", role: null, accessRevision: 0,
                userOrganization: store.memberships[0],
            },
            {
                id: "user-row", venueId: "house", userOrganizationId: "user-link",
                permissions: "EDIT_VENUE_INFO", role: null, accessRevision: 0,
                userOrganization: store.memberships[1],
            },
        );
        store.functions.push({
            id: "fn-1", organizationId: "org", name: "Recepcao",
            permissions: "CONFIRM_PROPOSAL_ATTENDANCE_LIST,VIEW_VENUE_CALENDAR",
        });
        const saved = await applyPermissionFunction(store.db, {
            venueId: "house", userId: "pessoa", actor: "gestor", functionId: "fn-1", mode: "venue",
            expectedRevision: `"user-row:0"`,
        });
        expect(saved.omitted).toEqual(["CONFIRM_PROPOSAL_ATTENDANCE_LIST"]);
        expect(saved.user?.permissions.sort()).toEqual(["EDIT_VENUE_INFO", "VIEW_VENUE_CALENDAR"]);
    });

    it("interseção vazia não grava", async () => {
        const store = memory();
        store.memberships.push(member("manager-link", "gestor", null), member("user-link", "pessoa", null));
        store.access.push(
            {
                id: "manager-row", venueId: "house", userOrganizationId: "manager-link",
                permissions: "MANAGE_VENUE_ACCESS,VIEW_VENUE_CALENDAR", role: null, accessRevision: 0,
                userOrganization: store.memberships[0],
            },
            {
                id: "user-row", venueId: "house", userOrganizationId: "user-link", permissions: "EDIT_VENUE_INFO",
                role: null, accessRevision: 0, userOrganization: store.memberships[1],
            },
        );
        store.functions.push({ id: "fn-1", organizationId: "org", name: "Recepcao", permissions: "CONFIRM_PROPOSAL_ATTENDANCE_LIST" });
        await expect(applyPermissionFunction(store.db, {
            venueId: "house", userId: "pessoa", actor: "gestor", functionId: "fn-1", mode: "venue",
            expectedRevision: `"user-row:0"`,
        })).rejects.toMatchObject({ status: 403, code: "PERMISSION_FUNCTION_EMPTY" });
        expect(store.access[1].permissions).toBe("EDIT_VENUE_INFO");
        expect(store.audits).toHaveLength(0);
    });

    it("repetir a mesma função não cria outra auditoria", async () => {
        const store = memory();
        store.memberships.push(member("admin-link", "admin", "EDIT_ORG_PERMISSIONS"), member("user-link", "pessoa", null));
        store.access.push({
            id: "row-1", venueId: "house", userOrganizationId: "user-link", permissions: "VIEW_VENUE_SITES",
            role: null, accessRevision: 0, userOrganization: store.memberships[1],
        });
        store.functions.push({ id: "fn-1", organizationId: "org", name: "Recepcao", permissions: "VIEW_VENUE_INFO" });
        const input = { venueId: "house", userId: "pessoa", actor: "admin", functionId: "fn-1", mode: "organization" as const };
        await applyPermissionFunction(store.db, input);
        await applyPermissionFunction(store.db, input);
        expect(store.audits).toHaveLength(1);
    });

    it("tirar o último gestor continua recusado", async () => {
        const store = memory();
        store.memberships.push(member("admin-link", "admin", "EDIT_ORG_PERMISSIONS"), member("user-link", "pessoa", null));
        store.access.push({
            id: "row-1", venueId: "house", userOrganizationId: "user-link", permissions: "MANAGE_VENUE_ACCESS",
            role: null, accessRevision: 0, userOrganization: store.memberships[1],
        });
        store.functions.push({ id: "fn-1", organizationId: "org", name: "Recepcao", permissions: "VIEW_VENUE_INFO" });
        await expect(applyPermissionFunction(store.db, {
            venueId: "house", userId: "pessoa", actor: "admin", functionId: "fn-1", mode: "organization",
        })).rejects.toMatchObject({ code: "VENUE_LAST_MANAGER" });
        expect(store.access[0].permissions).toBe("MANAGE_VENUE_ACCESS");
    });
});
