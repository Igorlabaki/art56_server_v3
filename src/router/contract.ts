import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import prisma from "../services/prisma-client";
import { insufficientVenuePermission, organizationRights, venueAccessNotFound } from "../use-cases/venue-access/policy";
import { createContractSchema } from "../zod/contract/create-contract-params-schema";
import { updateContractSchema } from "../zod/contract/update-contract-params-schema";
import { listContractFactory } from "../use-cases/contract/list-contract/factory-list-contract";
import { createContractFactory } from "../use-cases/contract/create-contract/factory-create-contract";
import { deleteContractFactory } from "../use-cases/contract/delete-contract/factory-delete-contract";
import { updateContractFactory } from "../use-cases/contract/update-contract/factory-update-contract"; 
import { getContractbyidFactory } from "../use-cases/contract/get-by-id-contract/factory-get-by-id-contract";


const contractRoutes = Router();
contractRoutes.use(ensureAuthenticate);

async function contractScope(id: string) {
    const contract = await prisma.contract.findUnique({ where: { id }, select: { organizationId: true } });
    if (!contract) throw venueAccessNotFound();
    return contract.organizationId;
}

async function assertContractRights(organizationId: string, actor: string, writing: boolean) {
    const rights = await organizationRights(prisma, organizationId, actor);
    if (!rights.has("EDIT_ORG_CONTRACTS") && (writing || !rights.has("VIEW_ORG_CONTRACTS"))) throw insufficientVenuePermission();
}

async function assertContractRelations(organizationId: string, venueIds: string[], clauseIds: string[] = []) {
    const matches = await Promise.all([
        prisma.venue.count({ where: { organizationId, id: { in: venueIds } } }),
        prisma.clause.count({ where: { organizationId, id: { in: clauseIds } } }),
    ]);
    if (matches[0] !== new Set(venueIds).size || matches[1] !== new Set(clauseIds).size) throw venueAccessNotFound();
}

// Create
contractRoutes.post("/create", accessHandler(async (req, res) => {
    const input = createContractSchema.parse(req.body);
    const organizationId = accessIdentifier.parse(input.organizationId);
    await assertContractRights(organizationId, accessActor(req), true);
    await assertContractRelations(organizationId, input.venueIds ?? []);
    const controller = createContractFactory();  
    await controller.handle(req, res);       
}));

// List
contractRoutes.get("/list", accessHandler(async (req, res) => {
    await assertContractRights(accessIdentifier.parse(req.query.organizationId), accessActor(req), false);
    const controller = listContractFactory();  
    await controller.handle(req, res);       
}));

// Delete
contractRoutes.delete("/delete/:contractId", accessHandler(async (req, res) => {
    await assertContractRights(await contractScope(accessIdentifier.parse(req.params.contractId)), accessActor(req), true);
    const controller = deleteContractFactory();  
    await controller.handle(req, res);       
}));

// Update
contractRoutes.put("/update", accessHandler(async (req, res) => {
    const input = updateContractSchema.parse(req.body);
    const organizationId = await contractScope(input.contractId);
    await assertContractRights(organizationId, accessActor(req), true);
    await assertContractRelations(organizationId, input.venueIds, input.clauses.flatMap(({ id }) => id ? [id] : []));
    const controller = updateContractFactory();  
    await controller.handle(req, res);       
}));
 
// Get By Id
// Update
contractRoutes.get("/getById/:contractId", accessHandler(async (req, res) => {
    await assertContractRights(await contractScope(accessIdentifier.parse(req.params.contractId)), accessActor(req), false);
    const controller = getContractbyidFactory();  
    await controller.handle(req, res);       
}));
 



export { contractRoutes };
