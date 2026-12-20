import { Router } from "express"
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listUserOrganizationFactory } from "../use-cases/user-organization/list-user-organization/factory-list-user-organization";
import { listUserOrganizationByOrganizationFactory } from "../use-cases/user-organization/list-user-organization-by-organization/factory-list-user-organization-by-organization";
import { getUserOrganizationByidFactory } from "../use-cases/user-organization/get-user-organization-by-user-id/factory-get-user-organization-by-id";
import prisma from "../services/prisma-client";
import { accessActor, accessHandler, accessIdentifier, accessPermissions, teamChoiceSchema } from "./venue-access";
import { editAccessOrganization, removeOrganizationMember, updateOrganizationVenueAccess } from "../use-cases/venue-access/organization";
import { requireOrganizationRights, venueAccessNotFound } from "../use-cases/venue-access/policy";
import { createUserOrganizationSchema } from "../zod/user-organization/create-user-organization-params-schema";
import { updateUserOrganizationSchema } from "../zod/user-organization/update-user-organization-params-schema";

const userorganizationRoutes = Router()

userorganizationRoutes.use(ensureAuthenticate)

userorganizationRoutes.get("/list?:userId?/:username?", async (req, res) => {
    req.query.userId = accessActor(req);
    const controller = listUserOrganizationFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Register
userorganizationRoutes.post("/create", accessHandler(async (req, res) => {
    const { organizationId, userId } = createUserOrganizationSchema.parse(req.body);
    const data = await editAccessOrganization(prisma, organizationId, accessActor(req), async (tx) => {
        const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
        if (!user) throw venueAccessNotFound();
        return tx.userOrganization.create({ data: { organizationId, userId } });
    });
    res.status(201).json({ success: true, data, count: 1, type: "UserOrganization" });
}));

// Register
userorganizationRoutes.put("/update", accessHandler(async (req, res) => {
    const { userOrganizationId, venuesPermissions } = updateUserOrganizationSchema.parse(req.body);
    const changes = venuesPermissions.map(({ venueId, permissions, team }) => ({
        venueId: accessIdentifier.parse(venueId), permissions: accessPermissions.parse(permissions),
        team: teamChoiceSchema.optional().parse(team),
    }));
    const data = await updateOrganizationVenueAccess(prisma, userOrganizationId, accessActor(req), changes);
    res.json({ success: true, data, count: 1, type: "UserOrganization" });
}));

userorganizationRoutes.get("/byOrganizationlist/:organizationId?/:username?", accessHandler(async (req, res) => {
    const organizationId = accessIdentifier.parse(req.query.organizationId);
    await requireOrganizationRights(prisma, organizationId, accessActor(req), "read");
    const controller = listUserOrganizationByOrganizationFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

userorganizationRoutes.get("/getById/:organizationId?", accessHandler(async (req, res) => {
    const id = accessIdentifier.parse(req.query.userOrganizationId);
    const target = await prisma.userOrganization.findUnique({ where: { id } });
    if (!target) throw venueAccessNotFound();
    if (target.userId !== accessActor(req)) {
        await requireOrganizationRights(prisma, target.organizationId, accessActor(req), "read");
    }
    const controller = getUserOrganizationByidFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

userorganizationRoutes.delete("/delete/:userOrganizationId", accessHandler(async (req, res) => {
    const id = accessIdentifier.parse(req.params.userOrganizationId);
    const data = await removeOrganizationMember(prisma, id, accessActor(req));
    res.json({ success: true, data, count: 1, type: "UserOrganization" });
}));

export { userorganizationRoutes }
