import { randomUUID } from "node:crypto";
import { HttpBadRequestError } from "../errors/errors-type/htttp-bad-request-error";
import { ServiceGallery, ServiceMenu, serviceGallerySchema, serviceMenuSchema } from "../zod/services/service-menu-schema";

export function identifyMenu(menu: ServiceMenu): ServiceMenu {
    return menu.map((section) => ({
        ...section,
        id: section.id ?? randomUUID(),
        items: section.items.map((item) => ({ ...item, id: item.id ?? randomUUID() })),
    }));
}

function imageIds(gallery: ServiceGallery) {
    return new Set(gallery.filter((art) => art.mimeType === "image/webp").map((art) => art.id));
}

export function assertMenuPhotos(menu: ServiceMenu | undefined, gallery: ServiceGallery) {
    const images = imageIds(gallery);
    if (menu?.some((section) => section.items.some((item) => item.photoArtworkId && !images.has(item.photoArtworkId)))) {
        throw new HttpBadRequestError("Uma foto do prato não pertence à galeria deste serviço.");
    }
}

export function readMenu(value: unknown): ServiceMenu | undefined {
    const parsed = serviceMenuSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
}

export function readGallery(value: unknown): ServiceGallery | undefined {
    const parsed = serviceGallerySchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
}

export function publicServiceComposition(menuValue: unknown, galleryValue: unknown) {
    const gallery = readGallery(galleryValue)?.filter((art) => art.isPublic);
    const images = imageIds(gallery ?? []);
    const menu = readMenu(menuValue)?.map((section) => ({
        ...section,
        items: section.items.map(({ photoArtworkId, ...item }) =>
            photoArtworkId && images.has(photoArtworkId) ? { ...item, photoArtworkId } : item),
    }));
    return { menu, gallery };
}

export function proposalServiceComposition(
    saved: { menu?: unknown; gallery?: unknown } | undefined,
    catalog?: { menu?: unknown; gallery?: unknown },
    menuUpdate?: ServiceMenu,
    galleryUpdate?: ServiceGallery,
    identifyEdited = true,
) {
    const menu = menuUpdate && identifyEdited ? identifyMenu(menuUpdate) : menuUpdate ?? readMenu(saved?.menu ?? catalog?.menu);
    const gallery = galleryUpdate ?? readGallery(saved?.gallery ?? catalog?.gallery);
    if (menuUpdate !== undefined || galleryUpdate !== undefined) assertMenuPhotos(menu, gallery ?? []);
    const published = publicServiceComposition(menu, gallery);
    return {
        ...(published.menu ? { menu: published.menu } : {}),
        ...(published.gallery ? { gallery: published.gallery } : {}),
    };
}
