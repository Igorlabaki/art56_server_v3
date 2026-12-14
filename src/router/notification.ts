import { Router } from "express";
import { proposalVenue, requireResourceScope, requireVenueScope, venueParam } from "../middleware/venue-membership";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listNotificationFactory } from "../use-cases/notification/list-notification/factory-list-notification";
import { readAllNotificationsFactory } from "../use-cases/notification/read-all/factory-read-all";
import { readNotificationsByProposalFactory } from "../use-cases/notification/read-by-proposal/factory-read-by-proposal";

const notificationRoutes = Router();

notificationRoutes.get("/list/:venueId", ensureAuthenticate, requireVenueScope(venueParam, ["VIEW_VENUE_NOTIFICATIONS"]), async (req, res) => {
    const controller = listNotificationFactory();
    await controller.handle(req, res);
});

notificationRoutes.patch("/read-by-proposal/:proposalId", ensureAuthenticate, requireResourceScope((req) => req.params.proposalId, proposalVenue, ["VIEW_VENUE_NOTIFICATIONS"]), async (req, res) => {
    const controller = readNotificationsByProposalFactory();
    await controller.handle(req, res);
});

notificationRoutes.patch("/read-all/:venueId", ensureAuthenticate, requireVenueScope(venueParam, ["VIEW_VENUE_NOTIFICATIONS"]), async (req, res) => {
    const controller = readAllNotificationsFactory();
    await controller.handle(req, res);
});

export { notificationRoutes };
