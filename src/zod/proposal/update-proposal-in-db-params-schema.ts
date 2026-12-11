import { z } from "zod";
import type { RentalPricingSnapshot } from "../../use-cases/proposal/rental-pricing";
import { serviceAddOnSchema } from "./service-composition-schema";
import { serviceGallerySchema } from "../services/service-menu-schema";
import { optionalProposalEmail } from "./proposal-email-schema";
import { EVENT_CATEGORIES } from "../../functions/event-category";

export const updateProposalInDbParam = z.object({
    proposalId: z.string(),
    expectedUpdatedAt: z.date().optional(),
    data: z.object({
        completeClientName: z.string().optional(),
        completeCompanyName: z.string().optional(),
        endDate: z.date().optional(),
        startDate: z.date().optional(),
        cpf: z.string().optional(),
        cnpj: z.string().optional(),
        whatsapp: z.string().optional(),
        approved: z.boolean().optional(),
        basePrice: z.number().optional(),
        rentalCategoryId: z.string().optional(),
        rentalPricing: z.custom<RentalPricingSnapshot>().optional(),
        amountPaid: z.number().optional(),
        guestNumber: z.number().optional(),
        totalAmount: z.number().optional(),
        extraHourPriceCents: z.number().int().nullable().optional(),
        extraHourCourtesyQuantity: z.number().nonnegative().optional(),
        exemptGuestCount: z.number().int().nonnegative().optional(),
        halfGuestCount: z.number().int().nonnegative().optional(),
        discountPercent: z.number().optional(),
        discountAmount: z.number().optional(),
        description: z.string().optional(),
        knowsVenue: z.boolean().optional(),
        adressComplement: z.string().optional(),
        email: optionalProposalEmail.optional(),
        extraHoursQty: z.number().optional(),
        extraHourPrice: z.number().optional(),
        serviceIds: z.array(z.string()).optional(),
        serviceLines: z.array(z.object({
            serviceId: z.string(),
            pricingType: z.enum(["FIXED", "PER_HOUR", "PER_PERSON"]),
            unitPrice: z.number(),
            quantity: z.number(),
            courtesyQuantity: z.number().optional(),
            halfQuantity: z.number().optional(),
            manualAttendance: z.boolean().optional(),
            addOns: serviceAddOnSchema.optional(),
            gallery: serviceGallerySchema.optional(),
            serviceName: z.string().optional(),
            menu: z.array(z.object({
                name: z.string(),
                items: z.array(z.object({ name: z.string(), description: z.string().optional() })),
            })).optional(),
            amount: z.number(),
        })).optional(),
        type: z.enum(["PRODUCTION", "BARTER", "OTHER", "EVENT", "OVERNIGHT"]).optional(),
        eventCategory: z.enum(EVENT_CATEGORIES).nullable().optional(),
        trafficSource: z.enum(["AIRBNB", "GOOGLE", "INSTAGRAM", "TIKTOK", "OTHER", "FRIEND", "FACEBOOK", "SELLER", "CHATGPT"]).optional(),
    })
});

export type UpdateProposalInDbParam = z.infer<typeof updateProposalInDbParam>;
