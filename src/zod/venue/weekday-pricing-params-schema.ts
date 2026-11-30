import { z } from "zod";

const filteredParams = z.object({
    venueId: z.string().trim().min(1),
    year: z.string().regex(/^\d{4}$/).transform(Number).pipe(z.number().int().min(1000).max(9998)),
    month: z.union([z.literal("all"), z.string().regex(/^(?:[1-9]|1[0-2])$/).transform(Number)]),
});

export const weekdayPricingParamsSchema = z.union([
    filteredParams,
    filteredParams.extend({ year: z.undefined(), month: z.undefined() }),
]);

export type WeekdayPricingParams = z.infer<typeof weekdayPricingParamsSchema>;
