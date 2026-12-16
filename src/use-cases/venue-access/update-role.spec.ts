import { describe, expect, it } from "vitest";
import { updateUserVenuePermissionSchema } from "../../zod/user-venue-permission/update-user-venue-permission-params-schema";
import { changeVenueAccess } from "./manage";
import { VenueAccessError } from "./policy";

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
        venue: { findUnique: async () => ({ organizationId: "org" }) },
        userOrganization: {
            findUnique: async ({ where }: { where: { userId_organizationId: { userId: string; organizationId: string } } }) =>
                memberships.find((row) => row.userId === where.userId_organizationId.userId && row.organizationId === where.userId_organizationId.organizationId) ?? null,
        },
        userVenuePermission: {
            findFirst: async ({ where }: { where: Record<string, any> }) => access.find((row) => matches(row, where)) ?? null,
            findMany: async ({ where }: { where: Record<string, any> }) => access.filter((row) => matches(row, where)),
            update: async ({ where, data }: { where: { id: string }; data: { permissions: string; role?: string; accessRevision: { increment: number } } }) => {
                const row = access.find((item) => item.id === where.id);
                if (!row) throw new Error("ausente");
                row.permissions = data.permissions;
                if (data.role !== undefined) row.role = data.role;
                row.accessRevision += data.accessRevision.increment;
                return row;
            },
        },
        venueAccessAudit: { create: async ({ data }: { data: unknown }) => data },
    };
    return { db: db as never, memberships, access };
}

function member(id: string, userId: string, orgPermissions: string | null): Membership {
    return {
        id, userId, organizationId: "org", user: { username: userId },
        userOrganizationPermission: orgPermissions === null ? null : { permissions: orgPermissions },
    };
}

const body = {
    userVenuePermissionId: "row-1",
    venueId: "house",
    permissions: ["VIEW_VENUE_INFO", "VIEW_AMOUNTS"],
};

describe("atualizar permissão do espaço sem papel", () => {
    it("aceita papel nulo ou ausente no corpo", () => {
        expect(updateUserVenuePermissionSchema.parse({ ...body, role: null }).role).toBeNull();
        expect(updateUserVenuePermissionSchema.parse(body).role).toBeUndefined();
    });

    it("grava o CSV e mantém o papel vazio", async () => {
        const store = memory();
        const admin = member("admin-link", "admin", "EDIT_ORG_PERMISSIONS");
        const person = member("user-link", "pessoa", null);
        store.memberships.push(admin, person);
        store.access.push({
            id: "row-1", venueId: "house", userOrganizationId: person.id, permissions: "VIEW_VENUE_INFO",
            role: null, accessRevision: 0, userOrganization: person,
        });
        await changeVenueAccess(store.db, {
            venueId: "house", accessId: "row-1", actor: "admin", mode: "organization",
            change: { action: "edit", role: null, permissions: ["VIEW_VENUE_INFO", "VIEW_AMOUNTS"] },
        });
        expect(store.access[0].permissions).toBe("VIEW_VENUE_INFO,VIEW_AMOUNTS");
        expect(store.access[0].role).toBeNull();
    });

    it("mantém o rótulo já gravado quando o papel não vem no pedido", async () => {
        const store = memory();
        const admin = member("admin-link", "admin", "EDIT_ORG_PERMISSIONS");
        const person = member("user-link", "pessoa", null);
        store.memberships.push(admin, person);
        store.access.push({
            id: "row-1", venueId: "house", userOrganizationId: person.id, permissions: "VIEW_VENUE_INFO",
            role: "Recepcao", accessRevision: 0, userOrganization: person,
        });
        await changeVenueAccess(store.db, {
            venueId: "house", accessId: "row-1", actor: "admin", mode: "organization",
            change: { action: "edit", permissions: ["VIEW_AMOUNTS"] },
        });
        expect(store.access[0].role).toBe("Recepcao");
        expect(store.access[0].permissions).toBe("VIEW_AMOUNTS");
    });

    it("recusa quem não edita os acessos da organização", async () => {
        const store = memory();
        const visitor = member("visitor-link", "visita", "VIEW_ORG_PERMISSIONS");
        const person = member("user-link", "pessoa", null);
        store.memberships.push(visitor, person);
        store.access.push({
            id: "row-1", venueId: "house", userOrganizationId: person.id, permissions: "VIEW_VENUE_INFO",
            role: null, accessRevision: 0, userOrganization: person,
        });
        await expect(changeVenueAccess(store.db, {
            venueId: "house", accessId: "row-1", actor: "visita", mode: "organization",
            change: { action: "edit", role: null, permissions: ["VIEW_AMOUNTS"] },
        })).rejects.toMatchObject({ status: 403, code: "VENUE_PERMISSION_REQUIRED" });
        expect(store.access[0].permissions).toBe("VIEW_VENUE_INFO");
    });

    it("recusa tirar a gestão do último responsável", async () => {
        const store = memory();
        const admin = member("admin-link", "admin", "EDIT_ORG_PERMISSIONS");
        const person = member("user-link", "pessoa", null);
        store.memberships.push(admin, person);
        store.access.push({
            id: "row-1", venueId: "house", userOrganizationId: person.id,
            permissions: "MANAGE_VENUE_ACCESS,VIEW_VENUE_INFO",
            role: null, accessRevision: 0, userOrganization: person,
        });
        await expect(changeVenueAccess(store.db, {
            venueId: "house", accessId: "row-1", actor: "admin", mode: "organization",
            change: { action: "edit", role: null, permissions: ["VIEW_VENUE_INFO"] },
        })).rejects.toBeInstanceOf(VenueAccessError);
        await expect(changeVenueAccess(store.db, {
            venueId: "house", accessId: "row-1", actor: "admin", mode: "organization",
            change: { action: "edit", role: null, permissions: ["VIEW_VENUE_INFO"] },
        })).rejects.toMatchObject({ status: 409, code: "VENUE_LAST_MANAGER" });
        expect(store.access[0].permissions).toBe("MANAGE_VENUE_ACCESS,VIEW_VENUE_INFO");
    });
});
