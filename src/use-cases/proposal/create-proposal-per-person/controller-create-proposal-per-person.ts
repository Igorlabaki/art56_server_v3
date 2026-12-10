import { Request, Response } from "express";
import { handleErrors } from "../../../errors/error-handler";
import { readOptionalUserId } from "../../../middleware/ensureAuthenticate";
import { CreateProposalPerPersonUseCase } from "./use-case-create-proposal-per-person";
import { createProposalPerPersonRequestParamsSchema, CreateProposalPerPersonRequestParamsSchema,  } from "../../../zod/proposal/create-proposal-per-person-params-schema";

class CreateProposalPerPersonController {
    constructor(private createProposalPerPersonUseCase: CreateProposalPerPersonUseCase) { }

    async handle(req: Request, resp: Response) {
        try {
            const body: CreateProposalPerPersonRequestParamsSchema = createProposalPerPersonRequestParamsSchema.parse(req.body);
            const response = await this.createProposalPerPersonUseCase.execute(body, readOptionalUserId(req));
            return resp.status(201).json(response);
        } catch (error) {
            const errorResponse = handleErrors(error);
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { CreateProposalPerPersonController };