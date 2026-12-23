import { createHash } from "node:crypto";
import { Prisma, Service } from "@prisma/client";

export function catalogServiceState(service: Service) {
    const { name, price, pricingType, description, photoId, imageUrl, venueId,
        rpaRequired, rpaMinPeople, warnWhenTeamMissing, archivedAt } = service;
    return {
        name, price, pricingType, description, photoId, imageUrl, venueId,
        rpaRequired, rpaMinPeople, warnWhenTeamMissing, archivedAt,
        menu: { equals: service.menu ?? Prisma.AnyNull },
        gallery: { equals: service.gallery ?? Prisma.AnyNull },
    } satisfies Prisma.ServiceWhereInput;
}

export function catalogServiceVersion(service: Service) {
    return createHash("sha256").update(JSON.stringify([service.id, catalogServiceState(service)])).digest("hex");
}
