import { z } from "zod";

export const listPersonRequestQuerySchema = z.object({
    proposalId: z.string().optional(),
    name: z.string().optional(),
    type: z.enum(["WORKER","GUEST"]),
})

export type ListPersonRequestQuerySchema = z.infer<typeof listPersonRequestQuerySchema>;

