import { z } from "zod";

export const getTrafficCountVenueDbSchema = z.object({
    year: z.number(),
    venueId: z.string(),
    approved: z.boolean(),
    month: z.number().int().min(1).max(12).optional(),
});

export type GetTrafficCountVenueDbSchema = z.infer<typeof getTrafficCountVenueDbSchema>;