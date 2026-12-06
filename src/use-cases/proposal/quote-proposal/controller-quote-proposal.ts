import { Response } from "express";
import { handleErrors } from "../../../errors/error-handler";
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import { quoteProposalBodySchema } from "../../../zod/proposal/quote-proposal-schema";
import { QuoteProposalUseCase } from "./use-case-quote-proposal";

function quotedServiceLines(value: unknown) {
    if (!Array.isArray(value)) return [];
    return value.flatMap((line) => {
        if (!line || typeof line !== "object") return [];
        const record = line as Record<string, unknown>;
        const serviceId = record.serviceId;
        const amount = record.amount;
        if (typeof serviceId !== "string" || typeof amount !== "number" || !Number.isFinite(amount)) return [];
        const rawName = typeof record.name === "string" ? record.name.trim() : "";
        return [{ serviceId, name: rawName || "Serviço", amount }];
    });
}

const QUOTE_DATA_KEYS = [
    "basePrice",
    "extraHoursQty",
    "extraHourPrice",
    "totalAmountService",
    "totalAmount",
    "minimumApplied",
] as const;

class QuoteProposalController {
    constructor(private quoteProposalUseCase: Pick<QuoteProposalUseCase, "execute">) { }

    async handle(req: AuthenticatedRequest, resp: Response) {
        try {
            const body = quoteProposalBodySchema.parse(req.body);
            const result = await this.quoteProposalUseCase.execute({ ...body, userId: req.user?.id }, true);

            const source = result.data as Record<string, unknown>;
            const data = Object.fromEntries(QUOTE_DATA_KEYS.map((key) => [key, source[key]]));
            for (const key of ["guestNumber", "payingGuestCount", "halfGuestCount", "extraHoursAvailable", "extraHourCourtesyQuantity", "automaticExtraHourPrice"]) {
                if (source[key] !== undefined) data[key] = source[key];
            }
            data.serviceLines = quotedServiceLines(source.serviceLines);

            return resp.status(200).json({
                success: true,
                message: result.message,
                data,
            });
        } catch (error) {
            const errorResponse = handleErrors(error);
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { QuoteProposalController };
