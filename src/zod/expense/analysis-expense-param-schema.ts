import { z } from "zod";

export const analysisExpenseRequestParamSchema = z.object({
    year: z.string().regex(/^\d{4}$/),
    month: z.coerce.number().int().min(1).max(12).optional(),
    venueId: z.string(),
})

export type AnalysisExpenseRequestParamSchema = z.infer<typeof analysisExpenseRequestParamSchema>;

