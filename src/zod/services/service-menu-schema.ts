import { z } from "zod";

const title = z.string().trim().min(1).max(120);

export const serviceMenuSchema = z.array(z.object({
    name: title,
    items: z.array(z.object({
        name: title,
        description: z.string().trim().max(500).optional(),
    })).max(100),
})).max(30);

export const serviceGallerySchema = z.array(z.object({
    id: z.string().uuid(),
    mimeType: z.enum(["image/webp", "application/pdf"]),
    caption: z.string().trim().max(160),
    isPublic: z.boolean(),
})).refine((items) => new Set(items.map((item) => item.id)).size === items.length);
