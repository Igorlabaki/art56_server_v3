import { z } from "zod";
import { SIMULATOR_PERIODS } from "../../functions/report-simulator-period";

export const simulatorBaselineParamsSchema = z.object({
    venueId: z.string().trim().min(1),
    period: z.enum(SIMULATOR_PERIODS),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
    month: z.coerce.number().int().min(1).max(12).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export type SimulatorBaselineParams = z.infer<typeof simulatorBaselineParamsSchema>;
