import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { requireResourceScope, requireVenueScope, venueBody } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { createSeasonalFeeFactory } from "../use-cases/seasonal-fee/create-seasonal-fee/factory-create-seasonal-fee";
import { listSeasonalFeeFactory } from "../use-cases/seasonal-fee/list-seasonal-fee/factory-list-seasonal-fee";
import { deleteSeasonalFeeFactory } from "../use-cases/seasonal-fee/delete-seasonal-fee/factory-delete-seasonal-fee";
import { updateSeasonalFeeFactory } from "../use-cases/seasonal-fee/update-seasonal-fee/factory-update-seasonal-fee";


const seasonalFeeRoutes = Router();
const editorRights = ["EDIT_VENUE_PRICES"];

async function recordVenue(id: string) {
    return (await prisma.seasonalFee.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

// Create
seasonalFeeRoutes.post("/create", ensureAuthenticate, requireVenueScope(venueBody, editorRights), async (req, res) => {
    const controller = createSeasonalFeeFactory();  
    await controller.handle(req, res);       
})

// List
seasonalFeeRoutes.get("/list/:venueId?/:title?", async (req, res) => {
    const controller = listSeasonalFeeFactory();  
    await controller.handle(req, res);       
})

// Delete
seasonalFeeRoutes.delete("/delete/:seasonalFeeId", ensureAuthenticate, requireResourceScope((req) => req.params.seasonalFeeId, recordVenue, editorRights), async (req, res) => {
    const controller = deleteSeasonalFeeFactory();  
    await controller.handle(req, res);       
})

// Update
seasonalFeeRoutes.put("/update", ensureAuthenticate, requireResourceScope((req) => req.body.seasonalFeeId, recordVenue, editorRights, venueBody), async (req, res) => {
    const controller = updateSeasonalFeeFactory();  
    await controller.handle(req, res);       
})

/* 
// Get By Id
seasonalfeeRoutes.get("/getById/:seasonalfeeId", getSeasonalFeeByIdFactory().handle);
//
// Get By Name
seasonalfeeRoutes.get("/getByArea/:area", getSeasonalFeeByAreaFactory().handle);
//
*/

export { seasonalFeeRoutes };
