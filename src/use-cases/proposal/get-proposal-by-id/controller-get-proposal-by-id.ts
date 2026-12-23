import { Request, Response } from "express"
import { handleErrors } from "../../../errors/error-handler";
import { GetProposalByIdUseCase } from "./use-case-get-proposal-by-id";
import { getByIdProposalSchema } from "../../../zod/proposal/get-by-id-proposal-params-schema";
import { paymentFilePath } from "../../../services/venue-private-file";
import { publicServiceComposition } from "../../../functions/service-menu";


class GetProposalByIdController {
    constructor(private getProposalByIdUseCase: GetProposalByIdUseCase) { }
    async handle(req: Request, resp: Response, privateDetails = false) {
        try {
            const query = getByIdProposalSchema.parse(req.params);
            const proposalById = await this.getProposalByIdUseCase.execute(query);
        
            if (privateDetails) {
                return resp.status(200).json({
                    ...proposalById, data: { ...proposalById.data, payments: proposalById.data.payments?.map(paymentFilePath) },
                });
            }
            return resp.status(200).json({
                ...proposalById,
                data: {
                    ...proposalById.data,
                    histories: [], payments: [], personList: [],
                    proposalServices: (proposalById.data.proposalServices ?? []).map((entry) => {
                        const { service, menu, gallery, ...line } = entry as typeof entry & {
                            service?: { menu?: unknown; gallery?: unknown };
                            menu?: unknown;
                            gallery?: unknown;
                        };
                        if (!service) {
                            return { ...line, ...publicServiceComposition(menu, gallery) };
                        }
                        const { menu: _catalogMenu, gallery: _catalogGallery, ...display } = service;
                        return { ...line, ...publicServiceComposition(menu, gallery), service: display };
                    }),
                },
            });
        } catch (error) {
            // Chamar o handleErrors para formatar o erro
            const errorResponse = handleErrors(error);

            // Retornar a resposta formatada
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { GetProposalByIdController }
