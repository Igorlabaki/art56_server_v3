import { Request, Response } from "express";
import { handleErrors } from "../../../errors/error-handler";
import prismaClient from "../../../services/prisma-client";
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import { ScheduleOpportunities, ScheduleOpportunityCursorExpired, scheduleOpportunityParams } from "./schedule-opportunities";

export async function scheduleOpportunitiesController(req: Request, res: Response) {
    const started = performance.now();
    res.setHeader("Cache-Control", "private, no-store");
    res.once("finish", () => {
        console.info("[schedule-opportunities] response", {
            status: res.statusCode, durationMs: Math.round(performance.now() - started),
        });
    });
    try {
        const params = scheduleOpportunityParams.parse({ ...req.query, venueId: req.params.venueId });
        const secret = process.env.JWT_SECRET_KEY;
        if (!secret) throw new Error("Cursor signing is not configured");
        const data = await new ScheduleOpportunities(prismaClient, secret).execute((req as AuthenticatedRequest).user?.id, params);
        return res.json({ success: true, message: "Sugestões da Agenda.", data, count: data.items.length });
    } catch (error) {
        if (error instanceof ScheduleOpportunityCursorExpired) {
            return res.status(409).json({ code: "CURSOR_EXPIRED", message: "Atualize a lista para continuar." });
        }
        const result = handleErrors(error);
        if (result.statusCode === 500) {
            return res.status(500).json({ message: "Não foi possível consultar as sugestões." });
        }
        return res.status(result.statusCode).json(result.body);
    }
}
