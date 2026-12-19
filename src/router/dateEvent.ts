import { NextFunction, Request, Response, Router } from "express";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listDateEventFactory } from "../use-cases/data-event/list-date-event/factory-list-date-event";
import { createDateFactory } from "../use-cases/data-event/create-data-event/factory-create-date-event";
import { deleteDateEventFactory } from "../use-cases/data-event/delete-data-event/factory-delete-date-event";
import { updateSameDayDateEventFactory } from "../use-cases/data-event/update-same-day-event/factory-update-same-day-date-event";
import { createOvernightDateFactory } from "../use-cases/data-event/create-overnight-data-event/factory-create-overnigth-date-event";
import { updateOverNigthDateEventFactory } from "../use-cases/data-event/update-overnigth-day-event/factory-update-overnigth-date-event";
import { proposalVenue, requireResourceScope, requireVenueScope, venueBody, venueQuery } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { proposalAuditContext } from "../use-cases/venue-audit/proposal-audit";

const dateEventRoutes = Router();
dateEventRoutes.use(ensureAuthenticate);
dateEventRoutes.use(proposalAuditContext);
const viewCalendar = ["VIEW_VENUE_CALENDAR", "VIEW_PROPOSAL_DATES", "VIEW_VENUE_EVENTS"];
const editCalendar = ["EDIT_VENUE_CALENDAR", "EDIT_PROPOSAL_DATES"];

async function eventVenue(id: string) {
    return (await prisma.dateEvent.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

function dateCreationScope(req: Request, res: Response, next: NextFunction) {
    if (req.body.proposalId) {
        return requireResourceScope((request) => request.body.proposalId, proposalVenue, editCalendar, venueBody)(req, res, next);
    }
    return requireVenueScope(venueBody, editCalendar)(req, res, next);
}

// Create
dateEventRoutes.post("/createSameDay", dateCreationScope, async (req, res) => {
    const controller = createDateFactory();  
    await controller.handle(req as AuthenticatedRequest, res);       
})

// Create
dateEventRoutes.post("/createOvernigth", dateCreationScope, async (req, res) => {
    const controller = createOvernightDateFactory();  
    await controller.handle(req as AuthenticatedRequest, res);       
})

// Update Same Day
dateEventRoutes.post("/updateSameDay", requireResourceScope((req) => req.body.dateEventId, eventVenue, editCalendar, venueBody), dateCreationScope, async (req, res) => {
    const controller = updateSameDayDateEventFactory();  
    await controller.handle(req as AuthenticatedRequest, res);       
})

// Update Same Day
dateEventRoutes.post("/updateOverNight", requireResourceScope((req) => req.body.dateEventId, eventVenue, editCalendar, venueBody), dateCreationScope, async (req, res) => {
    const controller = updateOverNigthDateEventFactory();  
    await controller.handle(req as AuthenticatedRequest, res);       
})

// List
dateEventRoutes.get("/list/:venueId?/:proposalId?", (req, res, next) => {
    if (req.query.proposalId !== undefined) {
        return requireResourceScope((request) => request.query.proposalId, proposalVenue, viewCalendar, venueQuery)(req, res, next);
    }
    return requireVenueScope(venueQuery, viewCalendar)(req, res, next);
}, async (req, res) => {
    const controller = listDateEventFactory();  
    await controller.handle(req as unknown as AuthenticatedRequest, res);
})

 // Delete
dateEventRoutes.delete("/delete/:dateEventId", requireResourceScope((req) => req.params.dateEventId, eventVenue, editCalendar), async (req, res) => {
    const controller = deleteDateEventFactory();  
    await controller.handle(req as unknown as AuthenticatedRequest, res);       
})

/*
// Update
dateEventRoutes.put("/update", async (req, res) => {
    const controller = updateTextFactory();  
    await controller.handle(req, res);       
}) */

/*
// Get By Id
dateEventRoutes.get("/getById/:textId", getTextByIdFactory().handle);
//
// Get By Name
dateEventRoutes.get("/getByArea/:area", getTextByAreaFactory().handle);
//
*/

export { dateEventRoutes };
