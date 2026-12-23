import { z } from "zod";

const title = z.string().trim().min(1).max(120);

export const serviceMenuSchema = z.array(z.object({
    id: z.string().uuid().optional(),
    name: title,
    items: z.array(z.object({
        id: z.string().uuid().optional(),
        name: title,
        description: z.string().trim().max(500).optional(),
        photoArtworkId: z.string().uuid().optional(),
    })).max(100),
})).max(30).superRefine((sections, context) => {
    const ids = new Set<string>();
    const check = (id: string | undefined, path: (string | number)[]) => {
        if (!id) return;
        if (ids.has(id)) {
            context.addIssue({ code: z.ZodIssueCode.custom, path, message: "Identificador repetido no cardápio." });
        }
        ids.add(id);
    };
    sections.forEach((section, index) => {
        check(section.id, [index, "id"]);
        section.items.forEach((item, position) => check(item.id, [index, "items", position, "id"]));
    });
});

export const serviceGallerySchema = z.array(z.object({
    id: z.string().uuid(),
    mimeType: z.enum(["image/webp", "application/pdf"]),
    caption: z.string().trim().max(160),
    isPublic: z.boolean(),
})).refine((items) => new Set(items.map((item) => item.id)).size === items.length);

export type ServiceMenu = z.infer<typeof serviceMenuSchema>;
export type ServiceGallery = z.infer<typeof serviceGallerySchema>;
