import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { requireResourceScope, requireVenueScope, venueBody, venueParam, venueQuery } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { makeCreateEmailConfigController } from "../use-cases/email-config/create-email-config/factory-create-email-config";
import { makeUpdateEmailConfigController } from "../use-cases/email-config/update-email-config/factory-update-email-config";
import { makeDeleteEmailConfigController } from "../use-cases/email-config/delete-email-config/factory-delete-email-config";
import { makeListEmailConfigController } from "../use-cases/email-config/list-email-config/factory-list-email-config";
import multer from "multer";
import { getEmailConfigByTypeFactory } from "../use-cases/email-config/get-by-type/factory-get-by-id-venue";

const emailConfigRoutes = Router();
emailConfigRoutes.use(ensureAuthenticate);
const readEmailConfig = ["VIEW_VENUE_SITES", "EDIT_VENUE_SITE", "SEND_PROPOSAL_INFO", "SEND_PROPOSAL_TEXT", "SEND_PROPOSAL_DOCUMENTS"];
const editEmailConfig = ["EDIT_VENUE_SITE"];

async function emailConfigVenue(id: string) {
    return (await prisma.emailConfig.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

// Configuração do Multer (memória)
const storage = multer.memoryStorage();
const upload = multer({ 
  storage
});

// Create
emailConfigRoutes.post("/create", upload.single("file"), requireVenueScope(venueBody, editEmailConfig), async (req, res) => {
    const controller = makeCreateEmailConfigController();
    await controller.handle(req, res);
});

// List
emailConfigRoutes.get("/list/:venueId", requireVenueScope(venueParam, readEmailConfig), async (req, res) => {
    const controller = makeListEmailConfigController();
    await controller.handle(req, res);
});

// List
emailConfigRoutes.get("/getByType/:venueId?/:type?", requireVenueScope(venueQuery, readEmailConfig), async (req, res) => {
    const controller = getEmailConfigByTypeFactory();
    await controller.handle(req, res);
});

// Delete
emailConfigRoutes.delete("/delete/:id", requireResourceScope((req) => req.params.id, emailConfigVenue, editEmailConfig), async (req, res) => {
    const controller = makeDeleteEmailConfigController();
    await controller.handle(req, res);
});

// Update
emailConfigRoutes.put("/update", upload.single("file"), requireResourceScope((req) => req.body.emailConfigId, emailConfigVenue, editEmailConfig, venueBody), async (req, res) => {
    const controller = makeUpdateEmailConfigController();
    await controller.handle(req, res);
});

export { emailConfigRoutes };
