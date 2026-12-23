import { Router } from "express";
import { listPersonFactory } from "../use-cases/person/list-person/factory-list-person";
import { createPersonFactory } from "../use-cases/person/create-person/factory-create-person";
import { deletePersonFactory } from "../use-cases/person/delete-person/factory-delete-person";
import { updatePersonFactory } from "../use-cases/person/update-person/factory-update-person";
import { getByIdPersonFactory } from "../use-cases/person/get-by-id-person/factory-get-by-id-person";
import { createmanyPersonFactory } from "../use-cases/person/create-many-person/factory-create-many-person";
import { listWebPersonFactory } from "../use-cases/person/web-list-person/factory-web-list-person";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { proposalVenue, requireResourceScope } from "../middleware/venue-membership";
import { readProposalKeyFromRequest } from "../functions/read-proposal-key";

const personRoutes = Router();
const readAttendance = ["VIEW_PROPOSAL_ATTENDANCE_LIST"];
const editAttendance = ["EDIT_PROPOSAL_ATTENDANCE_LIST"];
const personProposalScope = (permissions: readonly string[]) =>
    requireResourceScope((req) => readProposalKeyFromRequest(req), proposalVenue, permissions);

personRoutes.post("/create", async (req, res) => {
    const controller = createPersonFactory();
    await controller.handle(req, res);
})

personRoutes.post("/createMany", async (req, res) => {
    const controller = createmanyPersonFactory();
    await controller.handle(req, res);
})

personRoutes.get("/list?:proposalId?/:type?/:name?", async (req, res) => {
    const controller = listPersonFactory();
    await controller.handle(req, res);
})

personRoutes.get("/list?:proposalId?/:type?/:name?", async (req, res) => {
    const controller = listWebPersonFactory();
    await controller.handle(req, res);
})

personRoutes.delete("/delete/:personId", async (req, res) => {
    const controller = deletePersonFactory();
    await controller.handle(req, res);
})

personRoutes.put("/update", async (req, res) => {
    const controller = updatePersonFactory();
    await controller.handle(req, res);
})

personRoutes.put("/getById/:personId", async (req, res) => {
    const controller = getByIdPersonFactory();
    await controller.handle(req, res);
})

personRoutes.post("/private/create", ensureAuthenticate, personProposalScope(editAttendance), async (req, res) => {
    const controller = createPersonFactory();
    await controller.handle(req, res);
})

personRoutes.post("/private/createMany", ensureAuthenticate, personProposalScope(editAttendance), async (req, res) => {
    const controller = createmanyPersonFactory();
    await controller.handle(req, res);
})

personRoutes.get("/private/list", ensureAuthenticate, personProposalScope(readAttendance), async (req, res) => {
    const controller = listPersonFactory();
    await controller.handle(req, res);
})

personRoutes.delete("/private/delete/:personId", ensureAuthenticate, personProposalScope(editAttendance), async (req, res) => {
    const controller = deletePersonFactory();
    await controller.handle(req, res);
})

personRoutes.put("/private/update", ensureAuthenticate, personProposalScope(editAttendance), async (req, res) => {
    const controller = updatePersonFactory();
    await controller.handle(req, res);
})

personRoutes.put("/private/getById/:personId", ensureAuthenticate, personProposalScope(readAttendance), async (req, res) => {
    const controller = getByIdPersonFactory();
    await controller.handle(req, res);
})

export { personRoutes };
