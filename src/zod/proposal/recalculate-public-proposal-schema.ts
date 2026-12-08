import { z } from "zod";

export const recalculatePublicProposalBodySchema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    guestNumber: z.number().int().min(1),
    hours: z.number().positive().max(24),
    preview: z.literal(true).optional(),
    reviewKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).refine((input) => Number.isInteger(input.hours) || Boolean(input.preview || input.reviewKey), {
    message: "Informe uma quantidade inteira de horas.", path: ["hours"],
});

export type RecalculatePublicProposalBody = z.infer<typeof recalculatePublicProposalBodySchema>;
