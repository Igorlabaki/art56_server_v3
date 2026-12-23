import prismaClient from "../../../services/prisma-client";
import { ListSchedulesUseCase } from "./use-case-list-schedule";
import { ListScheduleController } from "./controller-list-schedule";
import { PrismaScheduleRepository } from "../../../repositories/in-prisma/schedule-in-prisma-repository";
import { PrismaProposalRepository } from "../../../repositories/in-prisma/proposal-in-prisma-repository";

export const listScheduleFactory = (): ListScheduleController => {
    const prismaScheduleRepository = new PrismaScheduleRepository(prismaClient);
    const prismaProposalRepository = new PrismaProposalRepository(prismaClient);
    const listScheduleUseCase = new ListSchedulesUseCase(prismaScheduleRepository, prismaProposalRepository);
    const listScheduleController = new ListScheduleController(listScheduleUseCase);

    return listScheduleController;
};
