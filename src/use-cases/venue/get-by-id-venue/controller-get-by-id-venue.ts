import { Request, Response } from "express"

import { handleErrors } from "../../../errors/error-handler";
import { GetVenueByIdUseCase } from "./use-case-get-by-id-venue";
import { getSelectedVenueRequestParamSchema } from "../../../zod/venue/get-selected-venue-param-schema";

class GetVenueByIdController {
    constructor(private getVenueByIdUseCase: GetVenueByIdUseCase) { }
    async handle(req: Request, resp: Response) {
        try {
            const query = getSelectedVenueRequestParamSchema.parse(req.query);
            const venueById = await this.getVenueByIdUseCase.execute(query);
            
            if (query.userId) return resp.status(200).json(venueById);
            const { attachments: _attachments, contracts: _contracts, userVenuePermissions: _permissions,
                ownerVenue: _owners, ...publicVenue } = venueById.data as typeof venueById.data & {
                    attachments?: unknown; contracts?: unknown; userVenuePermissions?: unknown; ownerVenue?: unknown;
                };
            return resp.status(200).json({ ...venueById, data: publicVenue });
        } catch (error) {
            // Chamar o handleErrors para formatar o erro
            const errorResponse = handleErrors(error);

            // Retornar a resposta formatada
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { GetVenueByIdController }
