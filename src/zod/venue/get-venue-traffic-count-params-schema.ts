import { z } from "zod";

export const getTrafficCountVenueSchema = z.object({
    year: z.string(),
    venueId: z.string(),
    approved: z.string().optional(),
    month: z.coerce.number().int().min(1).max(12).optional(),
});

export type GetTrafficCountVenueSchema = z.infer<typeof getTrafficCountVenueSchema>;