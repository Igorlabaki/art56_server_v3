import { z } from "zod";

export const signedContractInput = z.union([z.boolean(), z.enum(["true", "false"]).transform(value => value === "true")]).optional();

export const createDocumentSchema = z.object({
    title: z.string(),
    proposalId: z.string(),
    pdfUrl: z.string().optional(),
    imageUrl: z.string().optional(),
    thumbnailUrl:z.string().optional(),
    paymentId: z.string().optional(),
    isSignedContract: signedContractInput,
});

export type CreateDocumentRequestParams = z.infer<typeof createDocumentSchema>;
