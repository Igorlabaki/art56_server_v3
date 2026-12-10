import { Request, Response } from 'express';

import { handleErrors } from '../../../errors/error-handler';
import { partnerOriginAccess } from '../../../middleware/partnerAccess';
import { AuthenticatedRequest } from '../../../types/authenticated-request';
import { ListProposalUseCase } from './use-case-list-proposal';
import { listProposalRequestQuerySchema, ListProposalRequestQuerySchema } from '../../../zod/proposal/list-proposal-query-schema';

type OriginGate = (userId: string | undefined, venueId: string) => Promise<{ includeOrigin: boolean }>;

class ListProposalController {
  constructor(
    private listProposalsUseCase: ListProposalUseCase,
    private originAccess: OriginGate = partnerOriginAccess,
  ) { }

  async handle(req: Request, resp: Response) {
    try {
      const query: ListProposalRequestQuerySchema = listProposalRequestQuerySchema
        .parse(req.query);
      const userId = (req as AuthenticatedRequest).user?.id;
      const access = await this.originAccess(userId, query.venueId);
      if (query.sellerId || query.partnerContactId || access.includeOrigin) {
        resp.set("Cache-Control", "private, no-store");
        resp.set("Referrer-Policy", "no-referrer");
      }

      const response = await this.listProposalsUseCase.execute(query, {
        includeOrigin: access.includeOrigin,
      });
      return resp.status(200).json(response);

    } catch (error) {
      // Chamar o handleErrors para formatar o erro
      const errorResponse = handleErrors(error);

      // Retornar a resposta formatada
      return resp.status(errorResponse.statusCode).json(errorResponse.body);
    }
  }
}

export { ListProposalController };
