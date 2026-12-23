import prismaClient from "../../../services/prisma-client";
import { UpdatePersonUseCase } from "./use-case-update-person";
import { UpdatePersonController } from "./controller-update-person";
import { PrismaPersonRepository } from "../../../repositories/in-prisma/person-in-prisma-repository";
import { PrismaProposalRepository } from "../../../repositories/in-prisma/proposal-in-prisma-repository";

export const updatePersonFactory = () => {
  const prismaPersonRepository = new PrismaPersonRepository(prismaClient);
  const prismaProposalRepository = new PrismaProposalRepository(prismaClient);
  const updatePersonCase = new UpdatePersonUseCase(prismaPersonRepository, prismaProposalRepository);
  const updatePersonController = new UpdatePersonController(updatePersonCase);

  return updatePersonController;
};
