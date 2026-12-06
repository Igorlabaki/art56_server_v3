import { z } from "zod";

export const negotiatedPriceCents = z.number().int().positive().max(2147483647);

export const negotiatedServicePrices = z.array(z.object({
    serviceId: z.string().min(1),
    pricingType: z.enum(["FIXED", "PER_HOUR", "PER_PERSON"]),
    unitPriceCents: negotiatedPriceCents,
})).max(100).optional();

export type NegotiatedServicePrice = NonNullable<z.infer<typeof negotiatedServicePrices>>[number];
