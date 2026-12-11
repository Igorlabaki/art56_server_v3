import { z } from "zod";

export const portalSessionSchema = z.object({
    secret: z.string().min(1).max(256),
    venueKey: z.string().min(1).max(120),
    host: z.string().min(1).max(253),
}).strict();

export const portalPageSchema = z.object({
    limit: z.coerce.number().int().min(1).max(50).optional(),
    cursor: z.string().min(1).max(512).optional(),
}).strict();
