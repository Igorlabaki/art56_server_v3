import prismaClient from "../../../services/prisma-client";
import { DeleteScheduleUseCase } from "./use-case-delete-schedule";
import { DeleteScheduleController } from "./controller-delete-schedule";
import { PrismaScheduleRepository } from "../../../repositories/in-prisma/schedule-in-prisma-repository";
import { PrismaProposalRepository } from "../../../repositories/in-prisma/proposal-in-prisma-repository";

export const deleteScheduleFactory = () => {
  const prismaScheduleRepository = new PrismaScheduleRepository(prismaClient);
  const prismaProposalRepository = new PrismaProposalRepository(prismaClient);
  const deleteScheduleCase = new DeleteScheduleUseCase(prismaScheduleRepository, prismaProposalRepository);
  const deleteScheduleController = new DeleteScheduleController(deleteScheduleCase);

  return deleteScheduleController;
};
