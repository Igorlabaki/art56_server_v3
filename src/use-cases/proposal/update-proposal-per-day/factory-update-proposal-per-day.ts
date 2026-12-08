import prismaClient from "../../../services/prisma-client";
import { UpdateProposalPerDayUseCase } from "./use-case-update-proposal-per-day";
import { UpdateProposalPerDayController } from "./controller-update-proposal-per-day";
import { PrismaUserRepository } from "../../../repositories/in-prisma/user-in-prisma-repository";
import { PrismaVenueRepository } from "../../../repositories/in-prisma/venue-in-prisma-repository";
import { PrismaServiceRepository } from "../../../repositories/in-prisma/service-in-prisma-repository";
import { PrismaHistoryRepository } from "../../../repositories/in-prisma/history-in-prisma-repository";
import { PrismaProposalRepository } from "../../../repositories/in-prisma/proposal-in-prisma-repository";
import { PrismaGoalRepository } from "../../../repositories/in-prisma/goal-in-prisma-repository";
import { PrismaUserVenuePermissionRepository } from "../../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { ProposalQuoteAuthorizer } from "../proposal-quote-authorizer";
import { UpdateProposalPerPersonUseCase } from "../update-proposal-per-person/use-case-update-proposal-per-person";

export const updateProposalPerDayFactory = () => {
  const prismaUserRepository = new PrismaUserRepository(prismaClient);
  const prismaVenueRepository = new PrismaVenueRepository(prismaClient);
  const prismaServiceRepository = new PrismaServiceRepository(prismaClient);
  const prismaHistoryRepository = new PrismaHistoryRepository(prismaClient);
  const prismaProposalRepository = new PrismaProposalRepository(prismaClient);
  const prismaGoalRepository = new PrismaGoalRepository(prismaClient);
  const authorizer = new ProposalQuoteAuthorizer(prismaVenueRepository, new PrismaUserVenuePermissionRepository(prismaClient));
  const updateCategorized = new UpdateProposalPerPersonUseCase(
    prismaUserRepository, prismaVenueRepository, prismaServiceRepository, prismaHistoryRepository,
    prismaProposalRepository, prismaGoalRepository, authorizer,
  );
  const updateProposalUseCase = new UpdateProposalPerDayUseCase(
    prismaUserRepository,
    prismaVenueRepository,
    prismaServiceRepository,
    prismaHistoryRepository,
    prismaProposalRepository,
    prismaGoalRepository,
    authorizer,
    updateCategorized,
  );
  const updateProposalPerDayController = new UpdateProposalPerDayController(updateProposalUseCase);

  return updateProposalPerDayController;
};
