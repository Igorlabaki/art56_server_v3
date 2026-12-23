import { z } from "zod";
import { negotiatedPriceCents, negotiatedServicePrices } from "./negotiated-prices-schema";
import { optionalProposalEmail } from "./proposal-email-schema";
import { EVENT_CATEGORIES } from "../../functions/event-category";
import { serviceCourtesySchema } from "./service-courtesy-schema";
import { serviceAddOnsSchema, serviceAttendanceSchema, serviceGalleriesSchema, serviceMenusSchema } from "./service-composition-schema";

export const updateProposalPerPersonRequestParams = z.object({
    proposalId: z.string(),
    expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
    data: z.object({
        completeClientName: z.string(),
        completeCompanyName: z.string().optional(),
        date: z.string().optional(),
        startDay: z.string().optional(),
        endDay: z.string().optional(),
        venueId: z.string(),
        rentalCategoryId: z.string().uuid().optional(),
        endHour: z.string(),
        whatsapp: z.string(),
        startHour: z.string(),
        guestNumber: z.string(),
        description: z.string(),
        knowsVenue: z.boolean(),
        email: optionalProposalEmail,
        priceDecision: z.object({
            action: z.enum(["keep", "apply"]),
            savedCents: z.number().int().nonnegative(),
            proposedCents: z.number().int().nonnegative(),
            manual: z.boolean(),
        }).optional(),
        totalAmountInput: z.string(),
        extraHourPriceCents: negotiatedPriceCents.nullable().optional(),
        negotiatedServicePrices,
        extraHourCourtesyQuantity: z.number().nonnegative().optional(),
        exemptGuestCount: z.number().int().nonnegative().optional(),
        halfGuestCount: z.number().int().nonnegative().optional(),
        discountPercent: z.number().optional(),
        userId: z.string().optional(),
        serviceIds: z.array(z.string()),
        serviceHours: z.array(z.object({
            serviceId: z.string(),
            hours: z.number().int().min(0).max(8760),
        })).max(100).optional(),
        serviceCourtesy: serviceCourtesySchema,
        serviceAttendance: serviceAttendanceSchema.optional(),
        serviceMenus: serviceMenusSchema.optional(),
        serviceGalleries: serviceGalleriesSchema.optional(),
        serviceAddOns: serviceAddOnsSchema.optional(),
        adressComplement: z.string().optional(),
        type: z.enum(["EVENT", "OTHER", "BARTER", "PRODUCTION", "OVERNIGHT"]),
        eventCategory: z.enum(EVENT_CATEGORIES).nullable().optional(),
        trafficSource: z.enum(["AIRBNB" , "GOOGLE" , "INSTAGRAM" , "TIKTOK" , "OTHER" , "FRIEND" , "FACEBOOK" , "SELLER" , "CHATGPT"])
    })
});

export type UpdateProposalPerPersonRequestParams = z.infer<typeof updateProposalPerPersonRequestParams>;
