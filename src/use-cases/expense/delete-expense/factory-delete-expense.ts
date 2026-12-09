
import prismaClient from "../../../services/prisma-client";
import { DeleteExpenseUseCase } from "./use-case-delete-expense";
import { DeleteExpenseController } from "./controller-delete-expense";
import { PrismaExpenseRepository } from "../../../repositories/in-prisma/expense-in-prisma-repository";

export const deleteExpenseFactory = (actor:string) => {
  const prismaExpenseRepository = new PrismaExpenseRepository(prismaClient,actor);
  const deleteExpenseCase = new DeleteExpenseUseCase(prismaExpenseRepository);
  const deleteExpenseController = new DeleteExpenseController(deleteExpenseCase);

  return deleteExpenseController;
};
