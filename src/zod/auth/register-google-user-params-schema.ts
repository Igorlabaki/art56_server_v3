import { z } from "zod";

export const registerGoogleUserSchema = z.object({
    googleToken: z.string().trim().min(1).max(16384),
});

export type RegisterGoogleUserRequestParams = z.infer<typeof registerGoogleUserSchema>;
