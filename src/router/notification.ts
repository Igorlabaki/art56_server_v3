import { Router } from "express";
import { proposalVenue, requireResourceScope, requireVenueScope, venueParam } from "../middleware/venue-membership";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listNotificationFactory } from "../use-cases/notification/list-notification/factory-list-notification";
import { readAllNotificationsFactory } from "../use-cases/notification/read-all/factory-read-all";
import { readNotificationsByProposalFactory } from "../use-cases/notification/read-by-proposal/factory-read-by-proposal";
import { sellerAccess } from "../middleware/partnerAccess";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import { venueAccessNotFound } from "../use-cases/venue-access/policy";
import { VenueNotificationFeed } from "../repositories/in-prisma/venue-notification-feed";
import prisma from "../services/prisma-client";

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

notificationRoutes.patch("/seller-application/:venueId/:noticeId/read", ensureAuthenticate,
    requireVenueScope(venueParam, ["VIEW_VENUE_NOTIFICATIONS"]), sellerAccess("read"),
    accessHandler(async (req, res) => {
        const venueId = accessIdentifier.parse(req.params.venueId);
        const noticeId = accessIdentifier.parse(req.params.noticeId);
        const read = await new VenueNotificationFeed(prisma).markSellerNoticeRead(venueId, accessActor(req), noticeId);
        if (!read) throw venueAccessNotFound();
        res.status(204).end();
    }));

export { notificationRoutes };
