import prismaClient from "../../../services/prisma-client";
import { ListNotificationsUseCase } from "./use-case-list-notification";
import { ListNotificationController } from "./controller-list-notification";
import { PrismaNotificationRepository } from "../../../repositories/in-prisma/notification-in-prisma-repository";
import { VenueNotificationFeed } from "../../../repositories/in-prisma/venue-notification-feed";

export const listNotificationFactory = (): ListNotificationController => {
    const prismaNotificationRepository = new PrismaNotificationRepository(prismaClient);
    const listNotificationUseCase = new ListNotificationsUseCase(prismaNotificationRepository, new VenueNotificationFeed(prismaClient));
    const listNotificationController = new ListNotificationController(listNotificationUseCase);

    return listNotificationController;
};
