import { z } from "zod";

export const deleteScheduleRequestParamSchema = z.object({
    scheduleId: z.string(),
    proposalId: z.string().optional(),
})

export type DeleteScheduleRequestParamSchema = z.infer<typeof deleteScheduleRequestParamSchema>;

