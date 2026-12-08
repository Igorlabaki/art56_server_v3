import prismaClient from "../../../services/prisma-client";
import { DeleteDateEventUseCase } from "./use-case-delete-data-event";
import { DeleteDateEventController } from "./controller-delete-date-event";
import { PrismaDateEventRepository } from "../../../repositories/in-prisma/date-event-in-prisma-repository";

export const deleteDateEventFactory = () => {
  const prismaDateEventRepository = new PrismaDateEventRepository(prismaClient);
  const deleteDateEventCase = new DeleteDateEventUseCase(prismaDateEventRepository);
  const deleteDateEventController = new DeleteDateEventController(deleteDateEventCase);

  return deleteDateEventController;
};
