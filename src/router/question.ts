import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { requireResourceScope, requireVenueScope, venueBody } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { listQuestionFactory } from "../use-cases/question/list-question/factory-list-question";
import { createQuestionFactory } from "../use-cases/question/create-question/factory-create-question";
import { deleteQuestionFactory } from "../use-cases/question/delete-question/factory-delete-question";
import { updateQuestionFactory } from "../use-cases/question/update-question/factory-update-question";

const questionRoutes = Router();
const editorRights = ["EDIT_VENUE_SITE"];

async function recordVenue(id: string) {
    return (await prisma.question.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

// Create
questionRoutes.post("/create", ensureAuthenticate, requireVenueScope(venueBody, editorRights), async (req, res) => {
    const controller = createQuestionFactory();  
    await controller.handle(req, res);       
})

// List
questionRoutes.get("/list/:venueId?/:question?", async (req, res) => {
    const controller = listQuestionFactory();  
    await controller.handle(req, res);       
})

// Delete
questionRoutes.delete("/delete/:questionId", ensureAuthenticate, requireResourceScope((req) => req.params.questionId, recordVenue, editorRights), async (req, res) => {
    const controller = deleteQuestionFactory();  
    await controller.handle(req, res);       
})

// Update
questionRoutes.put("/update", ensureAuthenticate, requireResourceScope((req) => req.body.questionId, recordVenue, editorRights, venueBody), async (req, res) => {
    const controller = updateQuestionFactory();  
    await controller.handle(req, res);       
})

/* 
// Get By Id
questionRoutes.get("/getById/:questionId", getQuestionByIdFactory().handle);
//
// Get By Name
questionRoutes.get("/getByArea/:area", getQuestionByAreaFactory().handle);
//
*/

export { questionRoutes };
