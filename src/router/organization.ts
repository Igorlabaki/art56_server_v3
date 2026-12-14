import { Router } from "express"

import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { createOrganizationFactory } from "../use-cases/organization/create-organization/factory-create-owner";
import { listOrganizationFactory } from "../use-cases/organization/list-organization/factory-list-organization";
import { getOrganizationByidFactory } from "../use-cases/organization/get-organization-by-user-id/factory-get-organization-by-id";
import { deleteOrganizationFactory } from "../use-cases/organization/delete-organization/factory-delete-organization";
import { updateOrganizationFactory } from "../use-cases/organization/update-organization/factory-update-organization";
import { getHubDataFactory } from "../use-cases/webData/hub/factory-get-web-data";
import multer from "multer";
import { updateVenueOrganizationImageFactory } from "../use-cases/organization/update-venue-organization-images/factory-update-venue-organization-image";
import { getOrganizationWebDataFactory } from "../use-cases/webData/web-organization/factory-get-organization-web-data";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import prisma from "../services/prisma-client";
import { insufficientVenuePermission, organizationRights } from "../use-cases/venue-access/policy";
import { updateImageOrganizationRequestSchema } from "../zod/organization/update-image-organization-request-schema";

const organizationRoutes = Router()

const storage = multer.memoryStorage();
const upload = multer({ storage });

// Register
organizationRoutes.post("/create", ensureAuthenticate, upload.single("file"), async (req, res) => {
    req.body.userId = accessActor(req);
    const controller = createOrganizationFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// List
organizationRoutes.get("/list?:userId?:name", ensureAuthenticate, async (req, res) => {
    req.query.userId = accessActor(req);
    const controller = listOrganizationFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Get by Id
organizationRoutes.get("/getHubData?:organizationId", async (req, res) => {
    const controller = getHubDataFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})


// Get By Id
organizationRoutes.get("/getById?:organizationId?:venueName", ensureAuthenticate, accessHandler(async (req, res) => {
    const organizationId = accessIdentifier.parse(req.query.organizationId);
    const userId = accessActor(req);
    const membership = await prisma.userOrganization.findUnique({
        where: { userId_organizationId: { organizationId, userId } }, select: { id: true },
    });
    if (!membership) throw insufficientVenuePermission();
    const controller = getOrganizationByidFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

// Delete
organizationRoutes.delete("/delete/:organizationId", ensureAuthenticate, accessHandler(async (req, res) => {
    const organizationId = accessIdentifier.parse(req.params.organizationId);
    if (!(await organizationRights(prisma, organizationId, accessActor(req))).has("EDIT_ORG_INFO")) {
        throw insufficientVenuePermission();
    }
    const controller = deleteOrganizationFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

// Get by Id
organizationRoutes.get("/getOrganizationWebData/:organizationId?", async (req, res) => {
    const controller = getOrganizationWebDataFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})


// Update
organizationRoutes.put("/update", ensureAuthenticate, upload.single("file"), async (req, res) => {
    const controller = updateOrganizationFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Update Venue Organization Images
organizationRoutes.put("/update-venue-organization-images", ensureAuthenticate, accessHandler(async (req, res) => {
    const { organizationId, venueId, imageids } = updateImageOrganizationRequestSchema.parse(req.body);
    const userId = accessActor(req);
    const rights = await organizationRights(prisma, organizationId, userId);
    if (!rights.has("EDIT_ORG_SITE")) throw insufficientVenuePermission();
    const venue = await prisma.venue.findFirst({ where: { id: venueId, organizationId }, select: { id: true } });
    const count = await prisma.image.count({ where: { venueId, id: { in: imageids } } });
    if (!venue || count !== new Set(imageids).size) throw insufficientVenuePermission();
    const controller = updateVenueOrganizationImageFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

export { organizationRoutes }
