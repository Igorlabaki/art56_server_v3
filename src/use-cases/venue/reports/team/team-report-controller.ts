import type { Request, Response } from "express";
import { z } from "zod";
import { handleErrors } from "../../../../errors/error-handler";
import prismaClient from "../../../../services/prisma-client";
import type { AuthenticatedRequest } from "../../../../types/authenticated-request";
import { reportParamsSchema } from "../../../../zod/venue/report-params-schema";
import { reportAuthorizerFactory } from "../report-authorizer-factory";
import { reportEnvelope } from "../report-query";
import { buildTeamReport, buildTeamUserDates, readTeamAssignments } from "./team-report";

const teamReportParams = reportParamsSchema.pick({ venueId: true, year: true, month: true }).extend({
    serviceId: z.string().trim().min(1).optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const teamUserDatesParams = teamReportParams.extend({ userId: z.string().trim().min(1) });

function paginate<T>(items: T[], page: number, pageSize: number) {
    const offset = (page - 1) * pageSize;
    return { items: items.slice(offset, offset + pageSize), pagination: { page, pageSize, total: items.length } };
}

async function authorize(req: Request, venueId: string) {
    const userId = (req as AuthenticatedRequest).user?.id;
    await reportAuthorizerFactory().assert(userId, venueId, "VIEW_PROPOSAL_INFO");
}

export async function getTeamReport(req: Request, res: Response) {
    try {
        const params = teamReportParams.parse(req.query);
        await authorize(req, params.venueId);
        const { rows, ...report } = buildTeamReport(await readTeamAssignments(prismaClient, params), params.serviceId);
        const { items, pagination } = paginate(rows, params.page, params.pageSize);
        const period = { year: params.year, month: params.month ?? null };
        res.set("Cache-Control", "private, no-store").json(reportEnvelope({ ...report, period, rows: items, pagination }, "team"));
    } catch (error) {
        const response = handleErrors(error);
        res.status(response.statusCode).json(response.body);
    }
}

export async function getTeamUserDates(req: Request, res: Response) {
    try {
        const params = teamUserDatesParams.parse(req.query);
        await authorize(req, params.venueId);
        const dates = buildTeamUserDates(await readTeamAssignments(prismaClient, params, params));
        const { items, pagination } = paginate(dates, params.page, params.pageSize);
        res.set("Cache-Control", "private, no-store").json(reportEnvelope({ dates: items, pagination }, "team-user-dates"));
    } catch (error) {
        const response = handleErrors(error);
        res.status(response.statusCode).json(response.body);
    }
}
