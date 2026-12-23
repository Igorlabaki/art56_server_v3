import { z } from "zod";

export const getbyidScheduleRequestParamSchema = z.object({
    scheduleId: z.string(),
    proposalId: z.string().optional(),
})

export type GetByIdScheduleRequestParamSchema = z.infer<typeof getbyidScheduleRequestParamSchema>;

