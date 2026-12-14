import { Request, Response } from "express"

import { handleErrors } from "../../../errors/error-handler";
import { GetOrganizationByIdUseCase } from "./use-case-get-organization-by-id";
import { getByIdOrganizationSchema } from "../../../zod/organization/get-by-id-organization-params-schema";
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import prisma from "../../../services/prisma-client";
import { organizationRights } from "../../venue-access/policy";


class GetOrganizationByIdController {
    constructor(private getOrganizationByIdUseCase: GetOrganizationByIdUseCase) { }
    async handle(req: Request, resp: Response) {
        try {
            const query = getByIdOrganizationSchema.parse(req.query);
            const result = await this.getOrganizationByIdUseCase.execute(query);
            const actor = (req as AuthenticatedRequest).user.id;
            const { organizationId } = query;
            const [links, rights] = await Promise.all([
                prisma.userVenuePermission.findMany({
                    where: { venue: { organizationId }, userOrganization: { organizationId, userId: actor } },
                    select: { venueId: true },
                }),
                organizationRights(prisma, organizationId, actor),
            ]);
            const allowedVenueIds = new Set(links.map(({ venueId }) => venueId));
            const { venues, owners, ...organization } = result.data as typeof result.data & {
                venues?: Array<{ id: string }>; owners?: unknown[];
            };
            return resp.json({
                ...result,
                data: {
                    ...organization,
                    venues: venues?.filter(({ id }) => allowedVenueIds.has(id)) ?? [],
                    owners: rights.has("VIEW_ORG_OWNERS") || rights.has("EDIT_ORG_OWNERS") ? owners ?? [] : [],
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

export { GetOrganizationByIdController }
