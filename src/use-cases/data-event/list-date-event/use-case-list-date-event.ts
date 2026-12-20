import { ListDateEventRequestQuerySchema } from "../../../zod/dataEvent/list-date-event-query-schema";
import { DateEventRepositoryInterface } from "../../../repositories/interface/data-event-repository-interface";
import { UserVenuePermissionRepositoryInterface } from "../../../repositories/interface/user-venue-permission-repository-interface";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpTokenError } from "../../../errors/errors-type/http-token-error";

class ListDateEventsUseCase {
  constructor(
    private dateeventRepository: Pick<DateEventRepositoryInterface, "list">,
    private findVenue: (venueId: string) => Promise<{ organizationId: string } | null>,
    private venuePermissions: Pick<UserVenuePermissionRepositoryInterface, "getUserVenuePermission">,
  ) { }

  async execute(query: ListDateEventRequestQuerySchema, userId?: string) {
    const details = query.includeDetails ? await this.getDetailsAccess(query.venueId, userId) : undefined;
    const dateeventList = await this.dateeventRepository.list(query, details);

    const formatedResponse = {
      success: true,
      message: `Lista de datas com ${dateeventList?.length} items`,
      data: {
        dateEventList: dateeventList
      },
      count: dateeventList?.length,
      type: "List"
    }

    return formatedResponse;
  }

  private async getDetailsAccess(venueId?: string, userId?: string) {
    if (!userId) throw new HttpTokenError();
    if (!venueId) throw new HttpBadRequestError("Informe o espaço da agenda.");

    const venue = await this.findVenue(venueId);
    const membership = venue && await this.venuePermissions.getUserVenuePermission({
      venueId,
      userId,
      organizationId: venue.organizationId,
    });
    const permissions = new Set(membership?.permissions.split(",").map((permission) => permission.trim()));
    if (!permissions.has("VIEW_VENUE_CALENDAR")) {
      throw new HttpForbiddenError("Você não tem permissão para acessar a agenda deste espaço.");
    }

    const canViewProposal = permissions.has("VIEW_PROPOSAL_INFO");
    return {
      viewerUserId: userId,
      canViewProposal,
      canViewPersonalInfo: canViewProposal && permissions.has("VIEW_PROPOSAL_PERSONAL_INFO"),
      canMessage: permissions.has("SEND_PROPOSAL_TEXT"),
      canEditProposalDates: permissions.has("VIEW_PROPOSAL_DATES") && permissions.has("EDIT_PROPOSAL_DATES"),
    };
  }
}

export { ListDateEventsUseCase };
