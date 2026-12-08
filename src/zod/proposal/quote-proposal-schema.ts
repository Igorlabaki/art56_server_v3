import { ProposalType } from "@prisma/client";
import { z } from "zod";
import { negotiatedPriceCents, negotiatedServicePrices } from "./negotiated-prices-schema";
import { serviceCourtesySchema } from "./service-courtesy-schema";
import { serviceAddOnsSchema, serviceAttendanceSchema } from "./service-composition-schema";

const hourOfDay = z.string().regex(/^\d{2}:\d{2}$/);

export const quoteProposalBodySchema = z.object({
    venueId: z.string().min(1),
    rentalCategoryId: z.string().uuid().optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    startDay: z.string().optional(),
    endDay: z.string().optional(),
    startHour: hourOfDay,
    endHour: hourOfDay,
    guestNumber: z.number().int().min(1),
    extraHourPriceCents: negotiatedPriceCents.nullable().optional(),
    negotiatedServicePrices,
    extraHourCourtesyQuantity: z.number().nonnegative().optional(),
    exemptGuestCount: z.number().int().nonnegative().optional(),
    halfGuestCount: z.number().int().nonnegative().optional(),
    serviceIds: z.array(z.string()).max(100).default([]),
    serviceHours: z.array(z.object({
        serviceId: z.string(),
        hours: z.number().int().min(0).max(8760),
    })).max(100).default([]),
    serviceCourtesy: serviceCourtesySchema,
    serviceAttendance: serviceAttendanceSchema.optional(),
    serviceAddOns: serviceAddOnsSchema.optional(),
    type: z.nativeEnum(ProposalType),
});

export type QuoteProposalBody = z.infer<typeof quoteProposalBodySchema>;
