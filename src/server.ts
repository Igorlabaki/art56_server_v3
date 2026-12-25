import "dotenv/config";
import cors from "cors";
import express from "express";
import { textRoutes } from "./router/text";
import { authRoutes } from "./router/auth";
import { userRoutes } from "./router/user";
import { imageRoutes } from "./router/image";
import { tokenRoutes } from "./router/token";
import { venueRoutes } from "./router/venue";
import { ownerRoutes } from "./router/owner";
import { personRoutes } from "./router/person";
import { clauseRoutes } from "./router/clause";
import { contactRoutes } from "./router/contact";
import { serviceRoutes } from "./router/service";
import { taskRoutes } from "./router/tasks";
import { venueDocumentationRoutes } from "./router/venue-documentation";
import { partnerRoutes } from "./router/partners";
import { sellerRoutes } from "./router/sellers";
import { sellerPublicRoutes } from "./router/seller-public";
import { sellerAuthRoutes } from "./router/seller-auth";
import { sellerAccountRoutes, venueSellerMarketplaceRoutes } from "./router/seller-marketplace";
import { partnerPortalRoutes } from "./router/partner-portal";
import { expenseRoutes } from "./router/expense";
import { paymentRoutes } from "./router/payment";
import { proposalRoutes } from "./router/proposal";
import { proposalReferralRoutes } from "./router/proposal-referral";
import { questionRoutes } from "./router/question";
import { scheduleRoutes } from "./router/schedule";
import { contractRoutes } from "./router/contract";
import { documentRoutes } from "./router/document";
import { dateEventRoutes } from "./router/dateEvent";
import { organizationRoutes } from "./router/organization";
import { notificationRoutes } from "./router/notification";
import { userorganizationRoutes } from "./router/userOrganization";
import { userVenuePermissionRoutes } from "./router/userVenuePermission";
import { createVenueAccessRoutes } from "./router/venue-access";
import { createPermissionFunctionRoutes } from "./router/permission-function";
import { seasonalFeeRoutes } from "./router/seasonal-fee";
import { minimumPricePeriodRoutes } from "./router/minimum-price-period";
import { venueRuleRoutes } from "./router/venue-rule";
import { venueAmenityRoutes } from "./router/venue-amenity";
import { venuePhotoRoutes } from "./router/venue-photo";
import { attachmentRoutes } from "./router/attachment";
import { goalRoutes } from "./router/goal";
import { emailRoutes } from "./router/email";
import { emailConfigRoutes } from "./router/email-config";
import { userOrganizationPermissionRoutes } from "./router/useOrganizationPermission";
import { integrationsGoogleCalendarRoutes } from "./router/integrations-google-calendar";
import { integrationsInstagramRoutes } from "./router/integrations-instagram";

import { adminRoutes } from "./router/admin";
import { eventReviewRoutes } from "./router/event-reviews";

const app = express();
// Keep the dedicated boundary ahead of legacy CORS and body parsers.
if (process.env.EVENTHUB_MCP_ENABLED === "true") {
  app.use(require("./mcp/runtime").mcpRouter());
}

app.use(
  cors({
    origin: "*",
    methods: ["GET", "POST", "DELETE", "UPDATE", "PUT", "PATCH"],
  })
);

app.use(express.json());

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }))

app.use(eventReviewRoutes);
app.use('/admin', adminRoutes)
app.use('/auth', authRoutes)
app.use('/user', userRoutes)
app.use('/text', textRoutes)
app.use('/goal', goalRoutes)
app.use('/image', imageRoutes)
app.use('/email', emailRoutes)
app.use('/venue', venueRoutes)
app.use('/token', tokenRoutes)
app.use('/owner', ownerRoutes)
app.use('/person', personRoutes)
app.use('/clause', clauseRoutes)
app.use('/service', serviceRoutes)
app.use('/venues/:venueId/tasks', taskRoutes)
app.use('/venues/:venueId/documentation', venueDocumentationRoutes)
app.use('/venues/:venueId/access-users', createVenueAccessRoutes())
app.use('/venues/:venueId/partners', partnerRoutes)
app.use('/venues/:venueKey/sellers/public', sellerPublicRoutes())
app.use('/venues/:venueId/sellers', sellerRoutes)
app.use('/partner-portal', partnerPortalRoutes())
app.use('/seller-portal', partnerPortalRoutes(undefined, undefined, true))
app.use('/seller-auth', sellerAuthRoutes())
app.use('/seller-account', sellerAccountRoutes())
app.use('/venues/:venueId', venueSellerMarketplaceRoutes())
app.use('/venues/:venueId/proposals', proposalReferralRoutes)
app.use('/expense', expenseRoutes)
app.use('/payment', paymentRoutes)
app.use('/contact', contactRoutes)
app.use('/contract', contractRoutes)
app.use('/question', questionRoutes)
app.use('/document', documentRoutes)
app.use('/proposal', proposalRoutes)
app.use('/schedule', scheduleRoutes)
app.use('/dateEvent', dateEventRoutes)
app.use('/attachment', attachmentRoutes)
app.use('/seasonalFee', seasonalFeeRoutes)
app.use('/minimumPricePeriod', minimumPricePeriodRoutes)
app.use('/venue-rule', venueRuleRoutes)
app.use('/venue-amenity', venueAmenityRoutes)
app.use('/venue-photo', venuePhotoRoutes)
app.use('/notification', notificationRoutes)
app.use('/organization/:organizationId/permission-function', createPermissionFunctionRoutes())
app.use('/organization', organizationRoutes)
app.use('/userVenuePermission', userVenuePermissionRoutes)
app.use('/userOrganization', userorganizationRoutes)
app.use('/emailConfig', emailConfigRoutes)
app.use('/userOrganizationPermission', userOrganizationPermissionRoutes)
app.use('/integrations/google-calendar', integrationsGoogleCalendarRoutes)
app.use('/integrations/instagram', integrationsInstagramRoutes)

app.get('/', (req, res) => {
  res.send('API online!');
});

export default app;
