import { Router } from "express"
import type { UserVenuePermission } from "@prisma/client";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listUserVenuePermissionFactory } from "../use-cases/user-venue-permission/list-user-venue-permission/factory-list-user-venue-permission";
import prisma from "../services/prisma-client";
import { accessActor, accessHandler, accessIdentifier, accessPermissions, teamChoiceSchema } from "./venue-access";
import { changeVenueAccess } from "../use-cases/venue-access/manage";
import { requireOrganizationRights, venueAccessDenied, venueAccessNotFound } from "../use-cases/venue-access/policy";
import { createUserVenuePermissionSchema } from "../zod/user-venue-permission/create-user-venue-permission-params-schema";
import { updateUserVenuePermissionSchema } from "../zod/user-venue-permission/update-user-venue-permission-params-schema";
import { getUserVenuePermissionSchema } from "../zod/user-venue-permission/get-user-venue-permission-params-schema";

const userVenuePermissionRoutes = Router()

userVenuePermissionRoutes.use(ensureAuthenticate)

userVenuePermissionRoutes.get("/list", accessHandler(async (req, res) => {
    const id = accessIdentifier.parse(req.query.userOrganizationId);
    const membership = await prisma.userOrganization.findUnique({ where: { id } });
    if (!membership) throw venueAccessNotFound();
    if (membership.userId !== accessActor(req)) {
        await requireOrganizationRights(prisma, membership.organizationId, accessActor(req), "read");
    }
    await listUserVenuePermissionFactory().handle(req, res);
}));

userVenuePermissionRoutes.get("/get", accessHandler(async (req, res) => {
    const { venueId, organizationId, userId } = getUserVenuePermissionSchema.parse(req.query);
    accessIdentifier.parse(venueId);
    const actor = accessActor(req);
    if (actor !== userId) await requireOrganizationRights(prisma, organizationId, actor, "read");
    const row = await prisma.userVenuePermission.findFirst({
        where: { venueId, venue: { organizationId }, userOrganization: { organizationId, userId } },
    });
    if (!row) {
        if (actor === userId) throw venueAccessDenied(venueId);
        throw venueAccessNotFound();
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: row, count: 1, type: "Permission" });
}));

userVenuePermissionRoutes.post("/create", accessHandler(async (req, res) => {
    const { venueId, organizationId, userId, role, permissions } = createUserVenuePermissionSchema.parse(req.body);
    const saved = await changeVenueAccess(prisma, {
        venueId, organizationId, userId, actor: accessActor(req), mode: "organization",
        change: { action: "grant", role, permissions: accessPermissions.parse(permissions) },
        team: teamChoiceSchema.optional().parse(req.body.team),
    });
    res.status(201).json(legacyResponse(saved?.row));
}));

userVenuePermissionRoutes.put("/update", accessHandler(async (req, res) => {
    const { venueId, userVenuePermissionId, role, permissions } = updateUserVenuePermissionSchema.parse(req.body);
    const saved = await changeVenueAccess(prisma, {
        venueId, accessId: userVenuePermissionId, actor: accessActor(req), mode: "organization",
        change: { action: "edit", role, permissions: accessPermissions.parse(permissions) },
    });
    res.json(legacyResponse(saved?.row));
}));

userVenuePermissionRoutes.delete("/delete/:userVenuePermissionId", accessHandler(async (req, res) => {
    const id = accessIdentifier.parse(req.params.userVenuePermissionId);
    const row = await prisma.userVenuePermission.findUnique({ where: { id }, select: { venueId: true } });
    if (!row) throw venueAccessNotFound();
    const saved = await changeVenueAccess(prisma, {
        venueId: row.venueId, accessId: id, actor: accessActor(req), mode: "organization", change: { action: "revoke" },
    });
    res.json(legacyResponse(saved?.row));
}));

function legacyResponse(row?: UserVenuePermission & { userOrganization: unknown }) {
    if (!row) throw venueAccessNotFound();
    const { userOrganization: _membership, ...data } = row;
    return { success: true, message: "Acesso atualizado.", data, count: 1, type: "UserPermission" };
}

export { userVenuePermissionRoutes }
