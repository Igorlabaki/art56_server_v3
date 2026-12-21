import { z } from "zod";
import { signedContractInput } from "./create-document-params-schema";

export const updateDocumentSchema = z.object({
    documentId: z.string(),
    proposalId: z.string().optional(),
    title: z.string(),
    imageUrl: z.string().optional(),
    isSignedContract: signedContractInput,
});

export type UpdateDocumentRequestParams = z.infer<typeof updateDocumentSchema>;
