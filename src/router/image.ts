import multer from "multer";
import { Router, Request, Response } from "express";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { listImageFactory } from "../use-cases/image/list-image/factory-list-image";
import { createImageFactory } from "../use-cases/image/create-image/factory-create-image";
import { deleteImageFactory } from "../use-cases/image/delete-image/factory-delete-image";
import { updateImageFactory } from "../use-cases/image/update-image/factory-update-question";
import { getbytagImageFactory } from "../use-cases/image/get-by-tag-image/factory-get-by-tag-image";
import { createImageOrganizationFactory } from "../use-cases/image-organization/create-image-organization/factory-create-image-organization";
import { updateImageOrganizationFactory } from "../use-cases/image-organization/update-image-organization/factory-update-image-organization";
import { listImageOrganizationFactory } from "../use-cases/image-organization/list-image-organization/factory-list-image-organization";
import { getbytagImageOrganizationFactory } from "../use-cases/image-organization/get-by-tag-image-organization/factory-get-by-tag-image-organization";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { requireResourceScope, requireVenueScope, venueBody } from "../middleware/venue-membership";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import { insufficientVenuePermission, organizationRights, venueAccessNotFound } from "../use-cases/venue-access/policy";
import prisma from "../services/prisma-client";

// Configuração do Multer (memória)
const storage = multer.memoryStorage();
const upload = multer({ storage });

// Configuração do S3
const s3Client = new S3Client({
  region: process.env.AWS_REGION, // Defina no .env
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

const imageRoutes = Router();
const editSite = ["EDIT_VENUE_SITE"];

async function imageVenue(id: string) {
  return (await prisma.image.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

const editOrganizationSite = accessHandler(async (req, _res, next) => {
  const organizationId = accessIdentifier.parse(req.body.organizationId);
  if (!(await organizationRights(prisma, organizationId, accessActor(req))).has("EDIT_ORG_SITE")) throw insufficientVenuePermission();
  if (req.body.imageId) {
    const image = await prisma.image.findUnique({
      where: { id: accessIdentifier.parse(req.body.imageId) }, select: { organizationId: true },
    });
    if (!image || image.organizationId !== organizationId) throw venueAccessNotFound();
  }
  next();
});

// Create
imageRoutes.post("/upload", ensureAuthenticate, upload.single("file"), requireVenueScope(venueBody, editSite), (req, res) => {
  const controller = createImageFactory();
  controller.handle(req, res);
});

// Create
imageRoutes.post("/upload/image-organization", ensureAuthenticate, upload.single("file"), editOrganizationSite, (req, res) => {
  const controller = createImageOrganizationFactory();
  controller.handle(req, res);
});

  // List
  imageRoutes.get("/list?:venueId?/:description?", async (req, res) => {
      const controller = listImageFactory();  
      await controller.handle(req, res);       
  })

  // List
  imageRoutes.get("/organization/list?:organizationId?/:description?", async (req, res) => {
      const controller = listImageOrganizationFactory();  
      await controller.handle(req, res);       
  })

// Delete
imageRoutes.delete("/delete/:imageId", ensureAuthenticate, accessHandler(async (req, res, next) => {
    const imageId = accessIdentifier.parse(req.params.imageId);
    const image = await prisma.image.findUnique({ where: { id: imageId }, select: { venueId: true, organizationId: true } });
    if (!image) throw venueAccessNotFound();
    if (image.venueId) return requireVenueScope(() => image.venueId, editSite)(req, res, next);
    if (!image.organizationId
      || !(await organizationRights(prisma, image.organizationId, accessActor(req))).has("EDIT_ORG_SITE")) throw insufficientVenuePermission();
    next();
}), async (req, res) => {
    const controller = deleteImageFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Delete
imageRoutes.get("/getByTag?:venueId?/:tag?/:responsiveMode?", async (req, res) => {
    const controller = getbytagImageFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})
imageRoutes.get("/getByTag/image-organization?:organizationId?/:tag?/:responsiveMode?", async (req, res) => {
    const controller = getbytagImageOrganizationFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})
// update
imageRoutes.put("/update", ensureAuthenticate, upload.single("file"), (req, res, next) => {
  if (req.body.imageId) return requireResourceScope((request) => request.body.imageId, imageVenue, editSite, venueBody)(req, res, next);
  return requireVenueScope(venueBody, editSite)(req, res, next);
}, (req, res) => {
  const controller = updateImageFactory();
  controller.handle(req, res);
});

imageRoutes.put("/organization/update", ensureAuthenticate, upload.single("file"), editOrganizationSite, (req, res) => {
  const controller = updateImageOrganizationFactory();
  controller.handle(req, res);
});

    
export { imageRoutes };
