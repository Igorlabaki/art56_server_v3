import { Router } from "express";
import { listScheduleFactory } from "../use-cases/schedule/list-schedule/factory-list-schedule";
import { createScheduleFactory } from "../use-cases/schedule/create-schedule/factory-create-schedule";
import { deleteScheduleFactory } from "../use-cases/schedule/delete-schedule/factory-delete-schedule";
import { updateScheduleFactory } from "../use-cases/schedule/update-schedule/factory-update-schedule";
import { getByIdScheduleFactory } from "../use-cases/schedule/get-by-id-schedule/factory-get-by-id-schedule";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { proposalVenue, requireResourceScope } from "../middleware/venue-membership";
import { readProposalKeyFromRequest } from "../functions/read-proposal-key";

const scheduleRoutes = Router();
const readSchedule = ["VIEW_PROPOSAL_SCHEDULE"];
const editSchedule = ["EDIT_PROPOSAL_SCHEDULE"];
const scheduleProposalScope = (permissions: readonly string[]) =>
    requireResourceScope((req) => readProposalKeyFromRequest(req), proposalVenue, permissions);

scheduleRoutes.post("/create", async (req, res) => {
    const controller = createScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.get("/list?:proposalId?/:name?", async (req, res) => {
    const controller = listScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.delete("/delete/:scheduleId", async (req, res) => {
    const controller = deleteScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.put("/update", async (req, res) => {
    const controller = updateScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.get("/getById/:scheduleId", async (req, res) => {
    const controller = getByIdScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.post("/private/create", ensureAuthenticate, scheduleProposalScope(editSchedule), async (req, res) => {
    const controller = createScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.get("/private/list", ensureAuthenticate, scheduleProposalScope(readSchedule), async (req, res) => {
    const controller = listScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.delete("/private/delete/:scheduleId", ensureAuthenticate, scheduleProposalScope(editSchedule), async (req, res) => {
    const controller = deleteScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.put("/private/update", ensureAuthenticate, scheduleProposalScope(editSchedule), async (req, res) => {
    const controller = updateScheduleFactory();
    await controller.handle(req, res);
})

scheduleRoutes.get("/private/getById/:scheduleId", ensureAuthenticate, scheduleProposalScope(readSchedule), async (req, res) => {
    const controller = getByIdScheduleFactory();
    await controller.handle(req, res);
})

export { scheduleRoutes };
