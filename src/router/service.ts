import { Router } from "express"
import multer from "multer";

import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { SERVICE_IMAGE_MAX_BYTES } from "../functions/service-image";

import { listServiceFactory } from "../use-cases/service/list-service/factory-list-service";
import { createServiceFactory } from "../use-cases/service/create-service/factory-create-service";
import { deleteServiceFactory } from "../use-cases/service/delete-service/factory-delete-text";
import { updateServiceFactory } from "../use-cases/service/update-service/factory-update-service";
import { ARTWORK_MAX_BYTES, previewServiceArtwork, readServiceArtwork, uploadServiceArtwork } from "../use-cases/service/service-artwork";

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: SERVICE_IMAGE_MAX_BYTES },
})

const serviceRoutes = Router()
const artworkUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ARTWORK_MAX_BYTES, files: 1 } });

serviceRoutes.post("/artwork/:venueId", ensureAuthenticate, artworkUpload.single("file"), (req, res) =>
    uploadServiceArtwork(req as unknown as AuthenticatedRequest, res));
serviceRoutes.get("/artwork/:venueId/:id/preview", ensureAuthenticate, (req, res) =>
    previewServiceArtwork(req as unknown as AuthenticatedRequest, res));
serviceRoutes.get("/artwork/:venueId/:id", (req, res) => readServiceArtwork(
    req.params.venueId, req.params.id, typeof req.query.proposal === "string" ? req.query.proposal : undefined,
    typeof req.query.revision === "string" ? req.query.revision : undefined, res));

// Register
serviceRoutes.post("/create", ensureAuthenticate, upload.single("file"), async (req, res) => {
    const controller = createServiceFactory();  // Cria o controlador
    await controller.handle(req as unknown as AuthenticatedRequest, res);
})

// List
serviceRoutes.get("/list/:venueId?/:name?", async (req, res) => {
    const controller = listServiceFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Delete
serviceRoutes.delete("/delete/:serviceId",ensureAuthenticate, async (req, res) => {
    const controller = deleteServiceFactory();  // Cria o controlador
    await controller.handle(req as unknown as AuthenticatedRequest, res);
})

// Update
serviceRoutes.put("/update", ensureAuthenticate, upload.single("file"), async (req, res) => {
    const controller = updateServiceFactory();  // Cria o controlador
    await controller.handle(req as unknown as AuthenticatedRequest, res);
})

export { serviceRoutes }
