import prismaClient from "../../../services/prisma-client";

import { ListServicesUseCase } from "./use-case-list-venue";
import { ListServiceController } from "./controller-list-service";
import { PrismaServiceRepository } from "../../../repositories/in-prisma/service-in-prisma-repository";
import { PrismaUserVenuePermissionRepository } from "../../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { PrismaVenueRepository } from "../../../repositories/in-prisma/venue-in-prisma-repository";
import { ServiceAuthorizer } from "../service-authorizer";

export const listServiceFactory = (): ListServiceController => {
    const prismaServiceRepository = new PrismaServiceRepository(prismaClient);
    const authorizer = new ServiceAuthorizer(
        new PrismaVenueRepository(prismaClient),
        new PrismaUserVenuePermissionRepository(prismaClient),
    );
    const listServiceUseCase = new ListServicesUseCase(prismaServiceRepository, authorizer);
    const listServiceController = new ListServiceController(listServiceUseCase);

    return listServiceController;
};
