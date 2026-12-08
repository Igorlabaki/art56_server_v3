import { z } from "zod";

const clockSchema = z.string().regex(/^([01]\d|2[0-3]):(00|30)$/);

export const recalculatePublicProposalBodySchema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    guestNumber: z.number().int().min(1),
    startHour: clockSchema,
    endHour: clockSchema,
    preview: z.literal(true).optional(),
    reviewKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

export type RecalculatePublicProposalBody = z.infer<typeof recalculatePublicProposalBodySchema>;
