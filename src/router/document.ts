import multer from "multer";
import { Router } from "express";
import { listDocumentFactory } from "../use-cases/document/list-document/factory-list-document";
import { createDocumentFactory } from "../use-cases/document/create-document/factory-create-document";
import { deleteDocumentFactory } from "../use-cases/document/delete-document/factory-delete-document";
import { updateDocumentFactory } from "../use-cases/document/update-document/factory-update-document";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { proposalVenue, requireResourceScope } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { sendVenueFile } from "../services/venue-private-file";
import { accessHandler } from "./venue-access";
import { venueAccessNotFound } from "../use-cases/venue-access/policy";

const documentRoutes = Router();
documentRoutes.use(ensureAuthenticate);

const editDocuments = ["EDIT_PROPOSAL_DOCUMENTS"];
const viewDocuments = ["VIEW_PROPOSAL_DOCUMENTS", ...editDocuments];

async function documentVenue(id: string) {
  const document = await prisma.document.findUnique({ where: { id }, select: { proposal: { select: { venueId: true } } } });
  return document?.proposal.venueId;
}

// Configuração do Multer (memória)
const storage = multer.memoryStorage();
const upload = multer({ 
  storage
});


// Create
documentRoutes.post("/create", upload.single("file"), requireResourceScope((req) => req.body.proposalId, proposalVenue, editDocuments), (req, res) => {
  const controller = createDocumentFactory();
  controller.handle(req, res);
});

// List
documentRoutes.get("/list", requireResourceScope((req) => req.query.proposalId, proposalVenue, viewDocuments), async (req, res) => {
    const controller = listDocumentFactory();  
    await controller.handle(req, res);       
})

documentRoutes.get("/file/:documentId", requireResourceScope((req) => req.params.documentId, documentVenue, viewDocuments),
    accessHandler(async (req, res) => {
        const document = await prisma.document.findUnique({
            where: { id: String(req.params.documentId) }, select: { imageUrl: true, proposal: { select: { venueId: true } } },
        });
        if (!document) throw venueAccessNotFound();
        await sendVenueFile(res, document.imageUrl, document.proposal.venueId);
    }));

// Delete
documentRoutes.delete("/delete/:documentId", requireResourceScope((req) => req.params.documentId, documentVenue, editDocuments), async (req, res) => {
    const controller = deleteDocumentFactory();  
    await controller.handle(req, res);       
})

// Update
documentRoutes.put("/update", upload.single("file"), requireResourceScope((req) => req.body.documentId, documentVenue, editDocuments), (req, res) => {
  const controller = updateDocumentFactory();
  controller.handle(req, res);
});

/* 
// Get By Id
documentRoutes.get("/getById/:documentId", getDocumentByIdFactory().handle);
//
// Get By Name
documentRoutes.get("/getByArea/:area", getDocumentByAreaFactory().handle);
//
*/

export { documentRoutes };
