import { z } from "zod";

export const updateDocumentDbSchema = z.object({
    documentId: z.string(),
    data: z.object({
        title:  z.string(),
        imageUrl: z.string().optional(),
        fileType: z.enum(["IMAGE", "PDF"]).optional(),
        isSignedContract: z.boolean().optional(),
    }),
});

export type UpdateDocumentDbSchema = z.infer<typeof updateDocumentDbSchema>;
