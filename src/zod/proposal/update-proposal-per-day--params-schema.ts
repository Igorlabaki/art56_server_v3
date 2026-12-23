import { z } from "zod";
import { optionalProposalEmail } from "./proposal-email-schema";
import { EVENT_CATEGORIES } from "../../functions/event-category";
import { serviceCourtesySchema } from "./service-courtesy-schema";
import { serviceGalleriesSchema, serviceMenusSchema } from "./service-composition-schema";

export const updateProposalPerDayRequestParams = z.object({
    proposalId: z.string(),
    expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
    data: z.object({
        completeClientName: z.string(),
        completeCompanyName: z.string().optional(),
        venueId: z.string(),
        rentalCategoryId: z.string().uuid().optional(),
        endHour: z.string(),
        cpf: z.string().optional(),
        cnpj: z.string().optional(),
        endDay: z.string(),
        startDay: z.string(),
        whatsapp: z.string(),
        startHour: z.string(),
        guestNumber: z.string(),
        description: z.string(),
        knowsVenue: z.boolean(),
        email: optionalProposalEmail,
        totalAmountInput: z.string(),
        userId: z.string().optional(),
        serviceIds: z.array(z.string()).optional(),
        serviceMenus: serviceMenusSchema.optional(),
        serviceGalleries: serviceGalleriesSchema.optional(),
        serviceHours: z.array(z.object({
            serviceId: z.string(),
            hours: z.number().int().min(0).max(8760),
        })).max(100).optional(),
        serviceCourtesy: serviceCourtesySchema,
        adressComplement: z.string().optional(),
        type: z.enum(["EVENT", "OTHER", "BARTER", "PRODUCTION", "OVERNIGHT"]),
        eventCategory: z.enum(EVENT_CATEGORIES).nullable().optional(),
        trafficSource: z.enum(["AIRBNB" , "GOOGLE" , "INSTAGRAM" , "TIKTOK" , "OTHER" , "FRIEND" , "FACEBOOK" , "SELLER" , "CHATGPT"])
    })
});

export type UpdateProposalPerDayRequestParams = z.infer<typeof updateProposalPerDayRequestParams>;
