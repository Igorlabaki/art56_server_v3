import { z } from "zod";
import { serviceGallerySchema, serviceMenuSchema } from "../services/service-menu-schema";

export const serviceMenusSchema = z.record(serviceMenuSchema).refine((menus) => Object.keys(menus).length <= 100);
export const serviceGalleriesSchema = z.record(serviceGallerySchema).refine((entries) => Object.keys(entries).length <= 100);

export const serviceAttendanceSchema = z.array(z.object({
    serviceId: z.string().min(1),
    attended: z.number().int().nonnegative().optional(),
    half: z.number().int().nonnegative().default(0),
})).max(100);

export const serviceAddOnSchema = z.array(z.object({
    name: z.string().trim().min(1).max(120),
    pricingType: z.enum(["FIXED", "PER_PERSON"]),
    unitPriceCents: z.number().int().nonnegative().max(100_000_000),
    quantity: z.number().int().nonnegative().max(100_000),
})).max(50);

export const serviceAddOnsSchema = z.record(serviceAddOnSchema).refine((entries) => Object.keys(entries).length <= 100);
