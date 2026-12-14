import { Router } from "express";
import { requireResourceScope, requireVenueScope, venueBody, venueQuery } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { listGoalFactory } from "../use-cases/goal/list-goal/factory-list-goal";
import { createGoalFactory } from "../use-cases/goal/create-goal/factory-create-goal";
import { deleteGoalFactory } from "../use-cases/goal/delete-goal/factory-delete-goal";
import { updateGoalFactory } from "../use-cases/goal/update-goal/factory-update-goal";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";

const goalRoutes = Router();

goalRoutes.use(ensureAuthenticate)
const editGoals = ["EDIT_VENUE_PRICES"];

async function goalVenue(id: string) {
    return (await prisma.goal.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}
// Create
goalRoutes.post("/create", requireVenueScope(venueBody, editGoals), async (req, res) => {
    const controller = createGoalFactory();  
    await controller.handle(req, res);       
})

// List
goalRoutes.get("/list/:venueId?/:minValue?", requireVenueScope(venueQuery, ["VIEW_VENUE_PRICES", ...editGoals]), async (req, res) => {
    const controller = listGoalFactory();  
    await controller.handle(req, res);       
})

// Delete
goalRoutes.delete("/delete/:goalId", requireResourceScope((req) => req.params.goalId, goalVenue, editGoals), async (req, res) => {
    const controller = deleteGoalFactory();  
    await controller.handle(req, res);       
})

// Update
goalRoutes.put("/update", requireResourceScope((req) => req.body.goalId, goalVenue, editGoals, venueBody), async (req, res) => {
    const controller = updateGoalFactory();  
    await controller.handle(req, res);       
})

/* 
// Get By Id
goalRoutes.get("/getById/:goalId", getGoalByIdFactory().handle);
//
// Get By Name
goalRoutes.get("/getByArea/:area", getGoalByAreaFactory().handle);
//
*/

export { goalRoutes };
