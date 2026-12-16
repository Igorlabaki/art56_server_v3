import { Request, Response } from 'express';
import { handleErrors } from '../../../errors/error-handler';
import { ListNotificationsUseCase } from './use-case-list-notification';
import { listNotificationRequestQuerySchema, ListNotificationRequestQuerySchema } from '../../../zod/notification/list-notification-query-schema';
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import { canReadVenueSellerNotices, partnerOriginAccess } from "../../../middleware/partnerAccess";

type OriginGate = (userId: string | undefined, venueId: string) => Promise<{ includeOrigin: boolean }>;

class ListNotificationController {
  constructor(
    private listNotificationsUseCase: ListNotificationsUseCase,
    private originAccess: OriginGate = partnerOriginAccess,
  ) { }

  async handle(req: Request, resp: Response) {
    try {
      const query: ListNotificationRequestQuerySchema = listNotificationRequestQuerySchema.parse({
        ...req.query,
        venueId: req.params.venueId,
      });
      const userId = (req as AuthenticatedRequest).user?.id;
      const access = await this.originAccess(userId, query.venueId);
      if (query.sellerId || access.includeOrigin) {
        resp.set("Cache-Control", "private, no-store");
        resp.set("Referrer-Policy", "no-referrer");
      }
      const includesCommercialType = !query.type || query.type === "SELLER_APPLICATION";
      const sellerUserId = query.includeSellerApplications && includesCommercialType && userId && await canReadVenueSellerNotices(userId, query.venueId)
        ? userId : undefined;
      const response = await this.listNotificationsUseCase.execute(query, sellerUserId, {
        includeOrigin: access.includeOrigin,
      });
      // Retornar o token
      return resp.status(200).json(response);
    } catch (error) {
      // Chamar o handleErrors para formatar o erro
      const errorResponse = handleErrors(error);
      // Retornar a resposta formatada
      return resp.status(errorResponse.statusCode).json(errorResponse.body);
    }
  }
}

export { ListNotificationController };
