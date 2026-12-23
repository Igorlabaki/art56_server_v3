import prismaClient from "../../../services/prisma-client";
import { GetByIdPersonUseCase } from "./use-case-get-by-id-person";
import { GetByIdPersonController } from "./controller-get-by-id-person";
import { PrismaPersonRepository } from "../../../repositories/in-prisma/person-in-prisma-repository";
import { PrismaProposalRepository } from "../../../repositories/in-prisma/proposal-in-prisma-repository";

export const getByIdPersonFactory = () => {
  const prismaPersonRepository = new PrismaPersonRepository(prismaClient);
  const prismaProposalRepository = new PrismaProposalRepository(prismaClient);
  const getbyidPersonCase = new GetByIdPersonUseCase(prismaPersonRepository, prismaProposalRepository);
  const getbyidPersonController = new GetByIdPersonController(getbyidPersonCase);

  return getbyidPersonController;
};
