import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import prisma from "../services/prisma-client";
import { insufficientVenuePermission, organizationRights, venueAccessNotFound } from "../use-cases/venue-access/policy";
import { listClauseFactory } from "../use-cases/clause/list-clause/factory-list-clause";
import { createClauseFactory } from "../use-cases/clause/create-clause/factory-create-clause";
import { deleteClauseFactory } from "../use-cases/clause/delete-clause/factory-delete-clause";
import { updateClauseFactory } from "../use-cases/clause/update-clause/factory-update-clause";

const clauseRoutes = Router();
clauseRoutes.use(ensureAuthenticate);

async function assertClauseRights(organizationId: string, actor: string, writing: boolean) {
    const rights = await organizationRights(prisma, organizationId, actor);
    if (!rights.has("EDIT_ORG_CONTRACTS") && (writing || !rights.has("VIEW_ORG_CONTRACTS"))) throw insufficientVenuePermission();
}

async function clauseOrganization(id: string) {
    const clause = await prisma.clause.findUnique({ where: { id }, select: { organizationId: true } });
    if (!clause?.organizationId) throw venueAccessNotFound();
    return clause.organizationId;
}

// Create
clauseRoutes.post("/create", accessHandler(async (req, res) => {
    await assertClauseRights(accessIdentifier.parse(req.body.organizationId), accessActor(req), true);
    const controller = createClauseFactory();  
    await controller.handle(req, res);       
}));

// List
clauseRoutes.get("/list", accessHandler(async (req, res) => {
    await assertClauseRights(accessIdentifier.parse(req.query.organizationId), accessActor(req), false);
    const controller = listClauseFactory();  
    await controller.handle(req, res);       
}));

// Delete
clauseRoutes.delete("/delete/:clauseId", accessHandler(async (req, res) => {
    await assertClauseRights(await clauseOrganization(accessIdentifier.parse(req.params.clauseId)), accessActor(req), true);
    const controller = deleteClauseFactory();  
    await controller.handle(req, res);       
}));

// Update
clauseRoutes.put("/update", accessHandler(async (req, res) => {
    await assertClauseRights(await clauseOrganization(accessIdentifier.parse(req.body.clauseId)), accessActor(req), true);
    const controller = updateClauseFactory();  
    await controller.handle(req, res);       
}));

/* 
// Get By Id
clauseRoutes.get("/getById/:clauseId", getClauseByIdFactory().handle);
//
// Get By Name
clauseRoutes.get("/getByArea/:area", getClauseByAreaFactory().handle);
//
*/

export { clauseRoutes };
