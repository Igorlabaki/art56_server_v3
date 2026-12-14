import { Router } from "express";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import prisma from "../services/prisma-client";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import {
    createPermissionFunction, deletePermissionFunction, listPermissionFunctions, runPermissionFunction, updatePermissionFunction,
} from "../use-cases/permission-function/manage";

const bodySchema = z.object({
    name: z.string().max(80),
    permissions: z.array(z.string()).max(120),
}).strict();

export function createPermissionFunctionRoutes() {
    const routes = Router({ mergeParams: true });
    routes.use(ensureAuthenticate);
    routes.use((_req, res, next) => {
        res.setHeader("Cache-Control", "no-store");
        next();
    });
    routes.get("/", accessHandler(async (req, res) => {
        const organizationId = accessIdentifier.parse(req.params.organizationId);
        res.json(await runPermissionFunction(prisma, (tx) => listPermissionFunctions(tx, organizationId, accessActor(req))));
    }));
    routes.post("/", accessHandler(async (req, res) => {
        const organizationId = accessIdentifier.parse(req.params.organizationId);
        const body = bodySchema.parse(req.body);
        const created = await runPermissionFunction(prisma, (tx) => createPermissionFunction(tx, organizationId, accessActor(req), body));
        res.status(201).json(created);
    }));
    routes.patch("/:id", accessHandler(async (req, res) => {
        const organizationId = accessIdentifier.parse(req.params.organizationId);
        const id = accessIdentifier.parse(req.params.id);
        const body = bodySchema.parse(req.body);
        res.json(await runPermissionFunction(prisma, (tx) => updatePermissionFunction(tx, organizationId, accessActor(req), id, body)));
    }));
    routes.delete("/:id", accessHandler(async (req, res) => {
        const organizationId = accessIdentifier.parse(req.params.organizationId);
        const id = accessIdentifier.parse(req.params.id);
        await runPermissionFunction(prisma, (tx) => deletePermissionFunction(tx, organizationId, accessActor(req), id));
        res.status(204).end();
    }));
    return routes;
}
