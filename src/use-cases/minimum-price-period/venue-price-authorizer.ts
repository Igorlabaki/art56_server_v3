import { HttpForbiddenError } from "../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { HttpTokenError } from "../../errors/errors-type/http-token-error";
import { UserVenuePermissionRepositoryInterface } from "../../repositories/interface/user-venue-permission-repository-interface";
import { VenueRepositoryInterface } from "../../repositories/interface/venue-repository-interface";
import type { Venue } from "@prisma/client";

export type PricePermission = "VIEW_VENUE_PRICES" | "EDIT_VENUE_PRICES";

export class VenuePriceAuthorizer<T extends Pick<Venue, "organizationId"> = Venue> {
    constructor(
        private venueRepository: {
            getById(params: Parameters<VenueRepositoryInterface["getById"]>[0]): Promise<T | null>;
        },
        private permissionRepository: Pick<UserVenuePermissionRepositoryInterface, "getUserVenuePermission">,
    ) {}

    async assert(userId: string | undefined, venueId: string, permission: PricePermission, additionalPermission?: "VIEW_VENUE_INFO") {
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

        if (!granted.includes(permission) || (additionalPermission && !granted.includes(additionalPermission))) {
            throw new HttpForbiddenError("Voce nao tem permissao de precos neste espaco.");
        }
        return venue;
    }
}
