import prismaClient from "../../../services/prisma-client";
import { ListPersonsUseCase } from "./use-case-list-person";
import { ListPersonController } from "./controller-list-person";
import { PrismaPersonRepository } from "../../../repositories/in-prisma/person-in-prisma-repository";
import { PrismaProposalRepository } from "../../../repositories/in-prisma/proposal-in-prisma-repository";

export const listPersonFactory = (): ListPersonController => {
    const prismaPersonRepository = new PrismaPersonRepository(prismaClient);
    const prismaProposalRepository = new PrismaProposalRepository(prismaClient);
    const listPersonUseCase = new ListPersonsUseCase(prismaPersonRepository, prismaProposalRepository);
    const listPersonController = new ListPersonController(listPersonUseCase);

    return listPersonController;
};
