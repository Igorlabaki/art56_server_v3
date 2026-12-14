import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { requireResourceScope, requireVenueScope, venueBody } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { listTextFactory } from "../use-cases/text/list-text/factory-list-text";
import { createTextFactory } from "../use-cases/text/create-text/factory-create-text";
import { deleteTextFactory } from "../use-cases/text/delete-text/factory-delete-text";
import { updateTextFactory } from "../use-cases/text/update-text/factory-update-text";
import { createTextOrganizationFactory } from "../use-cases/text-organization/create-text-organization/factory-create-text-organization";
import { updateTextOrganizationFactory } from "../use-cases/text-organization/update-text-organization/factory-update-text-organization";
import { listTextOrganizationFactory } from "../use-cases/text-organization/list-text-organization/factory-list-text-organization";

const textRoutes = Router();
const editorRights = ["EDIT_VENUE_SITE"];

async function recordVenue(id: string) {
    return (await prisma.text.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

// Create
textRoutes.post("/create", ensureAuthenticate, requireVenueScope(venueBody, editorRights), async (req, res) => {
    const controller = createTextFactory();  
    await controller.handle(req, res);       
})

// Create
textRoutes.post("/create-text-organization", async (req, res) => {
    const controller = createTextOrganizationFactory();  
    await controller.handle(req, res);       
})

// List
textRoutes.get("/list/:venueId?/:area?", async (req, res) => {
    const controller = listTextFactory();  
    await controller.handle(req, res);       
})
// List
textRoutes.get("/list-text-organization/:organizationId?/:area?", async (req, res) => {
    const controller = listTextOrganizationFactory();  
    await controller.handle(req, res);       
})

// Delete
textRoutes.delete("/delete/:textId", ensureAuthenticate, requireResourceScope((req) => req.params.textId, recordVenue, editorRights), async (req, res) => {
    const controller = deleteTextFactory();  
    await controller.handle(req, res);       
})

// Update
textRoutes.put("/update", ensureAuthenticate, requireResourceScope((req) => req.body.textId, recordVenue, editorRights, venueBody), async (req, res) => {
    const controller = updateTextFactory();  
    await controller.handle(req, res);       
})

// Update
textRoutes.put("/update-text-organization", async (req, res) => {
    const controller = updateTextOrganizationFactory();  
    await controller.handle(req, res);       
})

/* 
// Get By Id
textRoutes.get("/getById/:textId", getTextByIdFactory().handle);
//
 
textRoutes.get("/getByArea/:area", getTextByAreaFactory().handle);

*/

export { textRoutes };
