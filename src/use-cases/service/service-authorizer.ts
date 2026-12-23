import { HttpForbiddenError } from "../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { HttpTokenError } from "../../errors/errors-type/http-token-error";
import { UserVenuePermissionRepositoryInterface } from "../../repositories/interface/user-venue-permission-repository-interface";
import { VenueRepositoryInterface } from "../../repositories/interface/venue-repository-interface";

export class ServiceAuthorizer {
    constructor(
        private venueRepository: Pick<VenueRepositoryInterface, "getById">,
        private permissionRepository: Pick<UserVenuePermissionRepositoryInterface, "getUserVenuePermission">,
    ) {}

    async assert(userId: string | undefined, venueId: string) {
        if (!userId) {
            throw new HttpTokenError();
        }

        const venue = await this.venueRepository.getById({ venueId });
        if (!venue) {
            throw new HttpResourceNotFoundError("Espaco");
        }

        const link = await this.permissionRepository.getUserVenuePermission({
            userId,
            organizationId: venue.organizationId,
            venueId,
        });

        const granted = (link?.permissions ?? "")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);

        if (!granted.includes("EDIT_VENUE_SERVICES")) {
            console.error("[service] permissao negada", { userId, venueId });
            throw new HttpForbiddenError("Voce nao tem permissao de servicos neste espaco.");
        }
    }

    async canView(userId: string | undefined, venueId: string) {
        return (await this.catalogPermissions(userId, venueId)).includes("VIEW_VENUE_SERVICES");
    }

    async catalogPermissions(userId: string | undefined, venueId: string) {
        if (!userId) return [];

        const venue = await this.venueRepository.getById({ venueId });
        if (!venue) return [];

        const link = await this.permissionRepository.getUserVenuePermission({
            userId,
            organizationId: venue.organizationId,
            venueId,
        });

        return (link?.permissions ?? "")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
    }
}
