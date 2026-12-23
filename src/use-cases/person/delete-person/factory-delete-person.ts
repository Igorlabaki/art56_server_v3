import prismaClient from "../../../services/prisma-client";
import { DeletePersonUseCase } from "./use-case-delete-person";
import { DeletePersonController } from "./controller-delete-person";
import { PrismaPersonRepository } from "../../../repositories/in-prisma/person-in-prisma-repository";
import { PrismaProposalRepository } from "../../../repositories/in-prisma/proposal-in-prisma-repository";

export const deletePersonFactory = () => {
  const prismaPersonRepository = new PrismaPersonRepository(prismaClient);
  const prismaProposalRepository = new PrismaProposalRepository(prismaClient);
  const deletePersonCase = new DeletePersonUseCase(prismaPersonRepository, prismaProposalRepository);
  const deletePersonController = new DeletePersonController(deletePersonCase);

  return deletePersonController;
};
