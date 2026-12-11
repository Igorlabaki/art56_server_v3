import { z } from "zod";

export const analysisExpenseRequestParamSchema = z.object({
    year: z.string(),
    venueId: z.string(),
    month: z.coerce.number().int().min(1).max(12).optional(),
})

export type AnalysisExpenseRequestParamSchema = z.infer<typeof analysisExpenseRequestParamSchema>;

