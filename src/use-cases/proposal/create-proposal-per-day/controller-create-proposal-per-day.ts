import { Request, Response } from "express";
import { handleErrors } from "../../../errors/error-handler";
import { readOptionalUserId } from "../../../middleware/ensureAuthenticate";
import { CreateProposalPerDayUseCase } from "./use-case-create-proposal-per-day";
import { createProposalPerDayRequestParamsSchema, CreateProposalPerDayRequestParamsSchema } from "../../../zod/proposal/create-proposal-per-day-params-schema";

class CreateProposalPerDayController {
    constructor(private createProposalPerDayUseCase: CreateProposalPerDayUseCase) { }

    async handle(req: Request, resp: Response) {
        try {
            const body: CreateProposalPerDayRequestParamsSchema = createProposalPerDayRequestParamsSchema.parse(req.body);
            const response = await this.createProposalPerDayUseCase.execute(body, readOptionalUserId(req));
            return resp.status(201).json(response);
        } catch (error) {
            const errorResponse = handleErrors(error);
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { CreateProposalPerDayController };