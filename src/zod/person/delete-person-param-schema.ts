import { z } from "zod";

export const deletePersonRequestParamSchema = z.object({
    personId: z.string(),
    proposalId: z.string().optional(),
})

export type DeletePersonRequestParamSchema = z.infer<typeof deletePersonRequestParamSchema>;

