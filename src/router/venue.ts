import { Router } from "express"
import { rentalCategoryRoutes } from "./rental-categories";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { deleteVenueFactory } from "../use-cases/venue/delete-venue/factory-delete-venue";
import { createVenueFactory } from "../use-cases/venue/create-venue/factory-create-session";
import { getVenuebyidFactory } from "../use-cases/venue/get-by-id-venue/factory-get-by-id-venue";
import { updateVenueFactory } from "../use-cases/venue/update-venue/factory-update-venue";
import { getVenueTrafficCountFactory } from "../use-cases/venue/get-traffic-count-venue/factory-get-traffic-count-venue";
import { getVenueAnalysiByMonthFactory } from "../use-cases/venue/get-analysis-by-month-venue/factory-get-analysis-by-month-venue";
import { listPermittedVenueFactory } from "../use-cases/venue/list-permitted-venues/factory-list-permitted-venue";
import { makeGetVenueAnalyticsController } from "../use-cases/venue/get-venue-analytics/factory-get-venue-analytics";
import { getWeekdayPricingFactory } from "../use-cases/venue/weekday-pricing/factory-get-weekday-pricing";
import multer from "multer";
import { getWebDataFactory } from "../use-cases/webData/web/factory-get-web-data";
import { updateVenuePaymentInfoFactory } from "../use-cases/venue/update-payment-info-venue/factory-update-venue";
import { updateVenueInfoFactory } from "../use-cases/venue/update-info-venue/factory-update-info-venue";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { getOccupancyReportFactory } from "../use-cases/venue/reports/occupancy/factory-get-occupancy-report";
import { getLeadTimeReportFactory } from "../use-cases/venue/reports/lead-time/factory-get-lead-time-report";
import { getServiceAdherenceReportFactory } from "../use-cases/venue/reports/service-adherence/factory-get-service-adherence-report";
import { getEventProfileReportFactory } from "../use-cases/venue/reports/event-profile/factory-get-event-profile-report";
import { getEventOriginReportFactory } from "../use-cases/venue/reports/event-origin/factory-get-event-origin-report";
import { getVisitStudyReportFactory } from "../use-cases/venue/reports/visit-study/factory-get-visit-study-report";
import { getAdsReportFactory } from "../use-cases/venue/reports/ads/factory-get-ads-report";
import { getCommercialAnalysisReportFactory } from "../use-cases/venue/reports/commercial-analysis/factory-get-commercial-analysis-report";
import { getSimulatorBaselineReportFactory } from "../use-cases/venue/reports/simulator-baseline/factory-get-simulator-baseline-report";
import { getTeamReport, getTeamUserDates } from "../use-cases/venue/reports/team/team-report-controller";
import { getVenuePresentationFactory } from "../use-cases/venue/get-venue-presentation/factory-get-venue-presentation";
import { createVenueLinkFactory, getVenueLinkEditorFactory, getVenueLinksFactory, hideVenueLinkFactory, orderVenueLinksFactory, saveVenueLinksFactory, setVenueLinkVisibleFactory } from "../use-cases/venue/venue-links/factory-venue-links";
import { getPublicSurfaceStatsFactory } from "../use-cases/venue/public-surface/factory-public-surface-stats";
import { mountPublicSurfaceCollection } from "../use-cases/venue/public-surface/controller-record-public-surface";
import { recordPublicSurfaceClickFactory, recordPublicSurfaceViewFactory } from "../use-cases/venue/public-surface/factory-record-public-surface";
import { reorderVenueImagesFactory } from "../use-cases/venue/reorder-venue-images/factory-reorder-venue-images";
import { chooseVenueImageFactory } from "../use-cases/venue/choose-venue-image/factory-choose-venue-image";
import { deleteVenueDomainFactory, getVenueDomainFactory, resolveVenueDomainFactory, saveVenueDomainFactory, verifyVenueDomainFactory } from "../use-cases/venue/venue-domain/factory-venue-domain";


import { scheduleOpportunitiesController } from "../use-cases/venue/schedule-opportunities/schedule-opportunities-controller";
import { requireVenueScope, venueBody, venueParam, venueQuery } from "../middleware/venue-membership";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import { organizationRights, insufficientVenuePermission, venueMembership } from "../use-cases/venue-access/policy";
import prisma from "../services/prisma-client";
import { venueAuditRoutes } from "./venue-audit";
import { proposalAuditContext } from "../use-cases/venue-audit/proposal-audit";
import { getEventPendencySettings, getVenueEventPendencies, putEventPendencySettings } from "../use-cases/event-pendencies/http";

const venueRoutes = Router()
venueRoutes.get("/:venueId/event-pendency-settings", ensureAuthenticate, requireVenueScope(venueParam, ["EDIT_VENUE_INFO"]), getEventPendencySettings);
venueRoutes.put("/:venueId/event-pendency-settings", ensureAuthenticate, requireVenueScope(venueParam, ["EDIT_VENUE_INFO"]), putEventPendencySettings);
venueRoutes.get("/:venueId/event-pendencies", ensureAuthenticate, getVenueEventPendencies);
venueRoutes.use("/:venueId/audit-events", venueAuditRoutes);
venueRoutes.get("/:venueId/schedule/opportunities", ensureAuthenticate, async (req, res) => {
    await scheduleOpportunitiesController(req, res);
});
venueRoutes.use(rentalCategoryRoutes);

venueRoutes.get("/domain/resolve", async (req, res) => {
    const controller = resolveVenueDomainFactory();
    await controller.handle(req, res);
})

venueRoutes.get("/domain/:venueId", ensureAuthenticate, async (req, res) => {
    const controller = getVenueDomainFactory();
    await controller.handle(req, res);
})

venueRoutes.put("/domain/:venueId", ensureAuthenticate, proposalAuditContext, async (req, res) => {
    const controller = saveVenueDomainFactory();
    await controller.handle(req, res);
})

venueRoutes.post("/domain/:venueId/verify", ensureAuthenticate, async (req, res) => {
    const controller = verifyVenueDomainFactory();
    await controller.handle(req, res);
})

venueRoutes.delete("/domain/:venueId", ensureAuthenticate, proposalAuditContext, async (req, res) => {
    const controller = deleteVenueDomainFactory();
    await controller.handle(req, res);
})

venueRoutes.get("/presentation/:venueId", async (req, res) => {
    const controller = getVenuePresentationFactory();
    await controller.handle(req, res);
})

venueRoutes.get("/links/:venueId/editor", ensureAuthenticate, async (req, res) => {
    const controller = getVenueLinkEditorFactory();
    await controller.handle(req, res);
})

mountPublicSurfaceCollection(venueRoutes, recordPublicSurfaceViewFactory, recordPublicSurfaceClickFactory);

venueRoutes.get("/links/:venueId/stats", ensureAuthenticate, async (req, res) => {
    const controller = getPublicSurfaceStatsFactory();
    await controller.handle(req, res);
})

venueRoutes.get("/links/:venueId", async (req, res) => {
    const controller = getVenueLinksFactory();
    await controller.handle(req, res);
})

venueRoutes.put("/links/:venueId/order", ensureAuthenticate, async (req, res) => {
    const controller = orderVenueLinksFactory();
    await controller.handle(req, res);
})

venueRoutes.put("/links/:venueId/visible", ensureAuthenticate, async (req, res) => {
    const controller = setVenueLinkVisibleFactory();
    await controller.handle(req, res);
})

venueRoutes.put("/links/:venueId/hide", ensureAuthenticate, async (req, res) => {
    const controller = hideVenueLinkFactory();
    await controller.handle(req, res);
})

venueRoutes.put("/links/:venueId/create", ensureAuthenticate, async (req, res) => {
    const controller = createVenueLinkFactory();
    await controller.handle(req, res);
})

venueRoutes.put("/links/:venueId", ensureAuthenticate, async (req, res) => {
    const controller = saveVenueLinksFactory();
    await controller.handle(req, res);
})

venueRoutes.put("/presentation/:venueId/image-order", ensureAuthenticate, async (req, res) => {
    const controller = reorderVenueImagesFactory();
    await controller.handle(req, res);
});

venueRoutes.put("/presentation/:venueId/image-choice", ensureAuthenticate, async (req, res) => {
    const controller = chooseVenueImageFactory();
    await controller.handle(req, res);
});

// Configuração do Multer (memória)
const storage = multer.memoryStorage();
const upload = multer({ storage });
const venueImages = upload.fields([
    { name: "file", maxCount: 1 },
    { name: "favicon", maxCount: 1 },
]);
// Register
venueRoutes.post("/create", ensureAuthenticate, venueImages, accessHandler(async (req, res) => {
    const organizationId = accessIdentifier.parse(req.body.organizationId);
    const actor = accessActor(req);
    if (!(await organizationRights(prisma, organizationId, actor)).has("EDIT_ORG_VENUES")) throw insufficientVenuePermission();
    req.body.userId = actor;
    const controller = createVenueFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));
// List
venueRoutes.get("/list?:organizationId?/:name?",ensureAuthenticate, async (req, res) => {
    const controller = listPermittedVenueFactory();
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

venueRoutes.get("/permittedVenueList?:organizationId?/:name?/:userId?",ensureAuthenticate, async (req, res) => {
    const controller = listPermittedVenueFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// List
venueRoutes.get("/trafficCount?:venueId/:year?/:approved?", ensureAuthenticate, requireVenueScope(venueQuery), async (req, res) => {
    const controller = getVenueTrafficCountFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// List
venueRoutes.get("/analysisByMonth?:venueId/:year?/:approved?", ensureAuthenticate, requireVenueScope(venueQuery), async (req, res) => {
    const controller = getVenueAnalysiByMonthFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Get by Id
venueRoutes.get("/getById", (req, res, next) => {
    if (req.query.userId !== undefined) return ensureAuthenticate(req, res, next);
    next();
}, accessHandler(async (req, res) => {
    if (req.query.userId !== undefined) {
        const actor = accessActor(req);
        await venueMembership(prisma, accessIdentifier.parse(req.query.venueId), actor);
        req.query.userId = actor;
        res.setHeader("Cache-Control", "no-store");
    }
    const controller = getVenuebyidFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

// Get by Id
venueRoutes.get("/getWebData/:venueId?", async (req, res) => {
    const controller = getWebDataFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Update
venueRoutes.put("/update", ensureAuthenticate, venueImages, requireVenueScope(venueBody, ["EDIT_VENUE_INFO"]), async (req, res) => {
    req.body.userId = accessActor(req);
    const controller = updateVenueFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})
// Update
venueRoutes.put("/update/payment-info", ensureAuthenticate, requireVenueScope(venueBody, ["EDIT_VENUE_PRICES"]), async (req, res) => {
    req.body.userId = accessActor(req);
    const controller = updateVenuePaymentInfoFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})
// Update
venueRoutes.put("/update/info", ensureAuthenticate, requireVenueScope(venueBody, ["EDIT_VENUE_INFO"]), async (req, res) => {
    req.body.userId = accessActor(req);
    const controller = updateVenueInfoFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})


// Delete
venueRoutes.delete("/delete/:venueId", ensureAuthenticate, accessHandler(async (req, res) => {
    const actor = accessActor(req);
    const { venue } = await venueMembership(prisma, accessIdentifier.parse(req.params.venueId), actor);
    if (!(await organizationRights(prisma, venue.organizationId, actor)).has("EDIT_ORG_VENUES")) throw insufficientVenuePermission();
    const controller = deleteVenueFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}));

// Analytics
venueRoutes.get("/analytics/:venueId", ensureAuthenticate, requireVenueScope(venueParam), async (req, res) => {
    const controller = makeGetVenueAnalyticsController();
    await controller.handle(req, res);
});

venueRoutes.get("/analytics/:venueId/weekday-pricing", ensureAuthenticate, async (req, res) => {
    await getWeekdayPricingFactory().handle(req as unknown as AuthenticatedRequest, res);
});

// Relatorios agregados (VIEW_VENUE_ANALYSIS checada no use case)
venueRoutes.get("/reports/occupancy", ensureAuthenticate, async (req, res) => {
    await getOccupancyReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/lead-time", ensureAuthenticate, async (req, res) => {
    await getLeadTimeReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/service-adherence", ensureAuthenticate, async (req, res) => {
    await getServiceAdherenceReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/event-profile", ensureAuthenticate, async (req, res) => {
    await getEventProfileReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/event-origin", ensureAuthenticate, async (req, res) => {
    await getEventOriginReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/visits", ensureAuthenticate, async (req, res) => {
    await getVisitStudyReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/ads", ensureAuthenticate, async (req, res) => {
    await getAdsReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/commercial-analysis", ensureAuthenticate, async (req, res) => {
    await getCommercialAnalysisReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/simulator-baseline", ensureAuthenticate, async (req, res) => {
    await getSimulatorBaselineReportFactory().handle(req as unknown as AuthenticatedRequest, res);
});
venueRoutes.get("/reports/team", ensureAuthenticate, getTeamReport);
venueRoutes.get("/reports/team/user-dates", ensureAuthenticate, getTeamUserDates);

export { venueRoutes }
