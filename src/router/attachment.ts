import { Router } from "express"
import { requireResourceScope, requireVenueScope, venueBody, venueQuery } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listAttachmentFactory } from "../use-cases/attachment/list-attachment/factory-list-attachment";
import { createAttachmentFactory } from "../use-cases/attachment/create-attachment/factory-create-attachment";
import { deleteAttachmentFactory } from "../use-cases/attachment/delete-attachment/factory-delete-attachment";
import { updateAttachmentFactory } from "../use-cases/attachment/update-attachment/factory-update-attachment";

const attachmentRoutes = Router()

attachmentRoutes.use(ensureAuthenticate)
const readAttachments = ["VIEW_VENUE_INFO", "VIEW_PROPOSAL_DOCUMENTS", "EDIT_VENUE_INFO"];
const editAttachments = ["EDIT_VENUE_INFO"];

async function attachmentVenue(id: string) {
    return (await prisma.attachment.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

// Register
attachmentRoutes.post("/create", requireVenueScope(venueBody, editAttachments), async (req, res) => {
    const controller = createAttachmentFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// List
attachmentRoutes.get("/list/:venueId?/:name?", requireVenueScope(venueQuery, readAttachments), async (req, res) => {
    const controller = listAttachmentFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Delete
attachmentRoutes.delete("/delete/:attachmentId", requireResourceScope((req) => req.params.attachmentId, attachmentVenue, editAttachments), async (req, res) => {
    const controller = deleteAttachmentFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Update
attachmentRoutes.put("/update", requireResourceScope((req) => req.body.attachmentId, attachmentVenue, editAttachments, (req) => req.body.data?.venueId), async (req, res) => {
    const controller = updateAttachmentFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

export { attachmentRoutes }
