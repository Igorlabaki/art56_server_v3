import { Response } from "express";
import { handleErrors } from "../../../errors/error-handler";
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import { weekdayPricingParamsSchema } from "../../../zod/venue/weekday-pricing-params-schema";
import { GetWeekdayPricingUseCase } from "./use-case-get-weekday-pricing";

export class GetWeekdayPricingController {
    constructor(private readonly useCase: GetWeekdayPricingUseCase) {}

    async handle(req: AuthenticatedRequest, res: Response) {
        try {
            const params = weekdayPricingParamsSchema.parse({ ...req.query, venueId: req.params.venueId });
            return res.status(200).json(await this.useCase.execute(req.user?.id, params));
        } catch (error) {
            const result = handleErrors(error);
            return res.status(result.statusCode).json(result.body);
        }
    }
}
