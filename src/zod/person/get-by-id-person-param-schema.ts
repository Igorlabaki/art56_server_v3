import { z } from "zod";

export const getbyidPersonRequestParamSchema = z.object({
    personId: z.string(),
    proposalId: z.string().optional(),
})

export type GetByIdPersonRequestParamSchema = z.infer<typeof getbyidPersonRequestParamSchema>;

