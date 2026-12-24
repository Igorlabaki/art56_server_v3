import { Response } from "express";
import { handleErrors } from "../../../../errors/error-handler";
import { AuthenticatedRequest } from "../../../../types/authenticated-request";
import { simulatorBaselineParamsSchema } from "../../../../zod/venue/simulator-baseline-params-schema";
import { GetSimulatorBaselineReportUseCase } from "./use-case-get-simulator-baseline-report";

class GetSimulatorBaselineReportController {
    constructor(private useCase: GetSimulatorBaselineReportUseCase) {}

    async handle(req: AuthenticatedRequest, resp: Response) {
        try {
            const params = simulatorBaselineParamsSchema.parse(req.query);
            const response = await this.useCase.execute(req.user?.id, params);
            return resp.status(200).json(response);
        } catch (error) {
            const errorResponse = handleErrors(error);
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { GetSimulatorBaselineReportController };
