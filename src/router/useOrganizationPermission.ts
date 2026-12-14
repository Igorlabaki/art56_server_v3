import { Router } from "express"
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listUserOrganizationPermissionFactory } from "../use-cases/user-organization-permission/list-user-organization-permission/factory-list-user-organization-permission";
import { getUserOrganizationPermissionByIdFactory } from "../use-cases/user-organization-permission/get-user-organization-permission-by-id/factory-get-user-organization-permission-id";
import prisma from "../services/prisma-client";
import { accessActor, accessHandler, accessIdentifier, accessPermissions } from "./venue-access";
import { editAccessOrganization, requireRemainingOrganizationAdmin } from "../use-cases/venue-access/organization";
import { EDIT_ORG_PERMISSIONS, requireOrganizationRights, venueAccessNotFound } from "../use-cases/venue-access/policy";
import { createUserOrganizationPermissionSchema } from "../zod/user-organization-permission/create-user-organization-permission-params-schema";
import { updateUserOrganizationPermissionSchema } from "../zod/user-organization-permission/update-user-organization-permission-params-schema";

const userOrganizationPermissionRoutes = Router()

userOrganizationPermissionRoutes.use(ensureAuthenticate)

userOrganizationPermissionRoutes.get("/list", accessHandler(async (req, res) => {
    const id = accessIdentifier.parse(req.query.userOrganizationId);
    const target = await prisma.userOrganization.findUnique({ where: { id } });
    if (!target) throw venueAccessNotFound();
    if (target.userId !== accessActor(req)) {
        await requireOrganizationRights(prisma, target.organizationId, accessActor(req), "read");
    }
    const controller = listUserOrganizationPermissionFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

userOrganizationPermissionRoutes.get("/byId", accessHandler(async (req, res) => {
    const organizationId = accessIdentifier.parse(req.query.organizationId);
    const userId = accessIdentifier.parse(req.query.userId);
    if (userId !== accessActor(req)) await requireOrganizationRights(prisma, organizationId, accessActor(req), "read");
    const controller = getUserOrganizationPermissionByIdFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

// Register
userOrganizationPermissionRoutes.post("/create", accessHandler(async (req, res) => {
    const { organizationId, userId, userOrganizationId, role, permissions } = createUserOrganizationPermissionSchema.parse(req.body);
    const csv = accessPermissions.parse(permissions).join(",");
    const data = await editAccessOrganization(prisma, organizationId, accessActor(req), async (tx) => {
        const target = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
        if (!target) throw venueAccessNotFound();
        const membership = await tx.userOrganization.upsert({
            where: { userId_organizationId: { organizationId, userId } },
            update: {}, create: { userId, organizationId },
        });
        if (userOrganizationId && membership.id !== userOrganizationId) throw venueAccessNotFound();
        return tx.userOrganizationPermission.create({ data: { userOrganizationId: membership.id, role, permissions: csv } });
    });
    res.status(201).json(organizationPermissionResponse(data));
}));

// Register
userOrganizationPermissionRoutes.put("/update", accessHandler(async (req, res) => {
    const { userOrganizationPermissionId: id, permissions, role } = updateUserOrganizationPermissionSchema.parse(req.body);
    const rights = accessPermissions.parse(permissions);
    const organizationId = await permissionOrganization(id);
    const data = await editAccessOrganization(prisma, organizationId, accessActor(req), async (tx) => {
        const current = await tx.userOrganizationPermission.findUnique({ where: { id } });
        if (!current) throw venueAccessNotFound();
        if (!rights.includes(EDIT_ORG_PERMISSIONS)) {
            await requireRemainingOrganizationAdmin(tx, organizationId, current.userOrganizationId, current.permissions);
        }
        return tx.userOrganizationPermission.update({ where: { id }, data: { role, permissions: rights.join(",") } });
    });
    res.json(organizationPermissionResponse(data));
}));

userOrganizationPermissionRoutes.delete("/delete/:userOrganizationPermissionId", accessHandler(async (req, res) => {
    const id = accessIdentifier.parse(req.params.userOrganizationPermissionId);
    const organizationId = await permissionOrganization(id);
    const data = await editAccessOrganization(prisma, organizationId, accessActor(req), async (tx) => {
        const current = await tx.userOrganizationPermission.findUnique({ where: { id } });
        if (!current) throw venueAccessNotFound();
        await requireRemainingOrganizationAdmin(tx, organizationId, current.userOrganizationId, current.permissions);
        return tx.userOrganizationPermission.delete({ where: { id } });
    });
    res.json(organizationPermissionResponse(data));
}));

async function permissionOrganization(id: string) {
    const row = await prisma.userOrganizationPermission.findUnique({
        where: { id }, select: { userOrganization: { select: { organizationId: true } } },
    });
    if (!row) throw venueAccessNotFound();
    return row.userOrganization.organizationId;
}

function organizationPermissionResponse(data: object) {
    return { success: true, data, count: 1, type: "UserOrganizationPermission" };
}

export { userOrganizationPermissionRoutes }
