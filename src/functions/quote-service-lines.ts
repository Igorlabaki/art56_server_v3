import type { NegotiatedServicePrice } from "../zod/proposal/negotiated-prices-schema";
import type { Prisma } from "@prisma/client";
import { serviceAddOnSchema } from "../zod/proposal/service-composition-schema";
import type { z } from "zod";
import { serviceGallerySchema, serviceMenuSchema } from "../zod/services/service-menu-schema";
import { publicServiceComposition } from "./service-menu";
import { calcEventDuration } from "./calc-event-duration";
import { HttpBadRequestError } from "../errors/errors-type/htttp-bad-request-error";

export type ServicePricingType = "FIXED" | "PER_HOUR" | "PER_PERSON";

export interface ServiceForQuote {
    id: string;
    venueId: string;
    price: number;
    pricingType: ServicePricingType;
    name?: string;
    menu?: Prisma.JsonValue;
    gallery?: Prisma.JsonValue;
}

export interface ServiceQuoteLine {
    serviceId: string;
    pricingType: ServicePricingType;
    unitPrice: number;
    quantity: number;
    courtesyQuantity: number;
    halfQuantity?: number;
    manualAttendance?: boolean;
    menu?: z.infer<typeof serviceMenuSchema>;
    gallery?: z.infer<typeof serviceGallerySchema>;
    serviceName?: string;
    addOns?: z.infer<typeof serviceAddOnSchema>;
    amount: number;
    negotiatedPrice?: boolean;
    name?: string;
}

export type CourtesyMode = "strict" | "clamp";

export const SERVICE_HOURS_MESSAGE = "Informe um número inteiro de horas para o serviço.";
export const MAX_SERVICE_HOURS = 8760;
export const COURTESY_MESSAGE = "Informe uma cortesia inteira, de 0 até a quantidade do serviço.";
export const MAX_COURTESY_QUANTITY = 100000;
export const MAX_COURTESY_ENTRIES = 100;

export function serviceHoursOverEventMessage(eventHours: number): string {
    const unit = eventHours === 1 ? "hora" : "horas";
    return `O serviço não pode ter mais horas do que o evento (${eventHours} ${unit}).`;
}

export function quoteServiceLines(input: {
    venueId: string;
    serviceIds: string[];
    services: ServiceForQuote[];
    guestNumber: number;
    startDate: Date;
    endDate: Date;
    hoursByServiceId?: Record<string, number>;
    courtesyByServiceId?: Record<string, number>;
    courtesyMode?: CourtesyMode;
    negotiatedPrices?: NegotiatedServicePrice[];
    attendance?: { serviceId: string; attended?: number; half: number }[];
    addOns?: Record<string, z.infer<typeof serviceAddOnSchema>>;
    copyComposition?: boolean;
}): ServiceQuoteLine[] {
    const byId = new Map(input.services.map((service) => [service.id, service]));
    const hours = calcEventDuration(input.startDate, input.endDate);
    const seen = new Set<string>();
    const attendance = new Map(input.attendance?.map((entry) => [entry.serviceId, entry]));
    if (attendance.size !== (input.attendance?.length ?? 0) ||
        [...attendance.keys()].some((id) => !input.serviceIds.includes(id) || byId.get(id)?.pricingType !== "PER_PERSON")) {
        throw new HttpBadRequestError("Revise a quantidade atendida dos serviços por pessoa.");
    }
    const overrides = new Map<string, NegotiatedServicePrice>();
    for (const price of input.negotiatedPrices ?? []) {
        const service = byId.get(price.serviceId);
        if (!input.serviceIds.includes(price.serviceId) || service?.pricingType !== price.pricingType ||
            overrides.has(price.serviceId) || !Number.isSafeInteger(price.unitPriceCents) || price.unitPriceCents < 1) {
            if (input.courtesyMode === "clamp") continue;
            throw new HttpBadRequestError("Revise os preços negociados dos serviços selecionados.");
        }
        overrides.set(price.serviceId, price);
    }

    return input.serviceIds.filter((serviceId) => {
        if (seen.has(serviceId)) return false;
        seen.add(serviceId);
        return true;
    }).map((serviceId) => {
        const service = byId.get(serviceId);
        if (!service || service.venueId !== input.venueId) {
            throw new HttpBadRequestError("Servico nao pertence a este espaco");
        }
        if (service.price < 0) {
            throw new HttpBadRequestError("Preco do servico nao pode ser negativo");
        }

        const attendanceEntry = attendance.get(serviceId);
        const quantity = attendanceEntry?.attended ?? quantityFor(service, hours, input.guestNumber, input.hoursByServiceId);
        const halfQuantity = attendanceEntry?.half ?? 0;
        if (attendanceEntry && (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > input.guestNumber ||
            !Number.isSafeInteger(halfQuantity) || halfQuantity < 0 || halfQuantity > quantity)) {
            throw new HttpBadRequestError("Revise o atendimento e as meias deste serviço.");
        }
        const courtesyQuantity = courtesyFor(
            service.id,
            quantity,
            input.courtesyByServiceId,
            input.courtesyMode ?? "strict",
        );
        const negotiated = overrides.get(serviceId);
        const unitPrice = negotiated ? negotiated.unitPriceCents / 100 : service.price;
        if (halfQuantity + courtesyQuantity > quantity) {
            throw new HttpBadRequestError("Meias e cortesias não podem ultrapassar a quantidade atendida.");
        }
        const unitCents = Math.round(unitPrice * 100);
        const addOns = input.addOns?.[serviceId];
        if (addOns?.some((item) => item.pricingType === "FIXED" ? item.quantity !== 1 : item.quantity > input.guestNumber)) {
            throw new HttpBadRequestError("Confira a quantidade cobrada dos adicionais.");
        }
        const baseAmount = attendanceEntry
            ? (unitCents * (quantity - courtesyQuantity - halfQuantity) + Math.round(unitCents * halfQuantity / 2)) / 100
            : unitPrice * (quantity - courtesyQuantity);
        const amount = addOns?.length
            ? (Math.round(baseAmount * 100) + addOns.reduce((total, item) => total + item.unitPriceCents * item.quantity, 0)) / 100
            : baseAmount;
        const composition: Partial<ReturnType<typeof publicServiceComposition>> = input.copyComposition
            ? publicServiceComposition(service.menu, service.gallery)
            : {};
        return {
            serviceId: service.id,
            pricingType: service.pricingType,
            unitPrice,
            ...(negotiated ? { negotiatedPrice: true } : {}),
            quantity,
            courtesyQuantity,
            ...(attendanceEntry ? { halfQuantity, manualAttendance: attendanceEntry.attended !== undefined } : {}),
            ...(addOns ? { addOns } : {}),
            ...(composition.menu ? { menu: composition.menu } : {}),
            ...(composition.gallery ? { gallery: composition.gallery } : {}),
            ...((composition.menu || composition.gallery) && service.name ? { serviceName: service.name } : {}),
            amount,
        };
    });
}

export function storedNegotiatedPrices(lines: Array<{ serviceId: string; negotiatedPrice?: boolean; pricingType?: string | null; unitPrice?: number | null }> = []): NegotiatedServicePrice[] {
    return lines.flatMap((line) => {
        if (!line.negotiatedPrice || !line.unitPrice || !line.pricingType ||
            (line.pricingType !== "FIXED" && line.pricingType !== "PER_HOUR" && line.pricingType !== "PER_PERSON")) return [];
        return [{ serviceId: line.serviceId, pricingType: line.pricingType, unitPriceCents: Math.round(line.unitPrice * 100) }];
    });
}

export function storedServiceAttendance(lines: Array<{
    serviceId: string;
    quantity?: number | null;
    halfQuantity?: number | null;
    manualAttendance?: boolean | null;
}>) {
    return lines.flatMap((line) => line.halfQuantity == null ? [] : [{
        serviceId: line.serviceId,
        attended: line.manualAttendance ? line.quantity ?? undefined : undefined,
        half: line.halfQuantity,
    }]);
}

export function storedServiceAddOns(lines: Array<{ serviceId: string; addOns?: unknown }>) {
    return Object.fromEntries(lines.flatMap((line) => {
        const parsed = serviceAddOnSchema.safeParse(line.addOns);
        return parsed.success ? [[line.serviceId, parsed.data] as const] : [];
    }));
}

export function serviceCourtesyMap(entries?: unknown): Record<string, number> {
    const map: Record<string, number> = {};
    if (entries === undefined || entries === null) return map;
    if (!Array.isArray(entries) || entries.length > MAX_COURTESY_ENTRIES) {
        throw new HttpBadRequestError(COURTESY_MESSAGE);
    }
    for (const entry of entries) {
        const serviceId = (entry as { serviceId?: unknown } | null)?.serviceId;
        const quantity = (entry as { quantity?: unknown } | null)?.quantity;
        if (typeof serviceId !== "string" || serviceId.length === 0 || !isValidCourtesy(quantity)) {
            throw new HttpBadRequestError(COURTESY_MESSAGE);
        }
        if (Object.prototype.hasOwnProperty.call(map, serviceId)) {
            throw new HttpBadRequestError(COURTESY_MESSAGE);
        }
        map[serviceId] = quantity;
    }
    return map;
}

export function hasCourtesy(map?: Record<string, number>): boolean {
    return Object.values(map ?? {}).some((quantity) => quantity > 0);
}

function isValidCourtesy(value: unknown): value is number {
    return typeof value === "number"
        && Number.isInteger(value)
        && value >= 0
        && value <= MAX_COURTESY_QUANTITY;
}

function courtesyFor(
    serviceId: string,
    quantity: number,
    courtesyByServiceId: Record<string, number> | undefined,
    mode: CourtesyMode,
): number {
    if (!courtesyByServiceId || !Object.prototype.hasOwnProperty.call(courtesyByServiceId, serviceId)) {
        return 0;
    }
    const courtesy = courtesyByServiceId[serviceId];
    if (!isValidCourtesy(courtesy)) {
        throw new HttpBadRequestError(COURTESY_MESSAGE);
    }
    if (courtesy <= quantity) return courtesy;
    if (mode === "clamp") return quantity;
    throw new HttpBadRequestError(COURTESY_MESSAGE);
}

export function serviceHoursMap(entries?: { serviceId: string; hours: number }[]): Record<string, number> {
    const map: Record<string, number> = {};
    for (const entry of entries ?? []) {
        if (Object.prototype.hasOwnProperty.call(map, entry.serviceId)) {
            throw new HttpBadRequestError(SERVICE_HOURS_MESSAGE);
        }
        map[entry.serviceId] = entry.hours;
    }
    return map;
}

export function assertChosenServiceHours(
    serviceIds: string[],
    services: ServiceForQuote[],
    hoursByServiceId: Record<string, number>,
    eventHours: number,
) {
    const byId = new Map(services.map((service) => [service.id, service]));
    const seen = new Set<string>();
    for (const serviceId of serviceIds) {
        if (seen.has(serviceId)) continue;
        seen.add(serviceId);
        const service = byId.get(serviceId);
        if (service?.pricingType !== "PER_HOUR") continue;
        if (!Object.prototype.hasOwnProperty.call(hoursByServiceId, serviceId)) {
            throw new HttpBadRequestError(SERVICE_HOURS_MESSAGE);
        }
        const chosen = hoursByServiceId[serviceId];
        if (Number.isInteger(chosen) && chosen > eventHours) {
            throw new HttpBadRequestError(serviceHoursOverEventMessage(eventHours));
        }
    }
}

export function sumServiceQuote(lines: ServiceQuoteLine[]): number {
    return lines.reduce((total, line) => total + line.amount, 0);
}

function quantityFor(
    service: ServiceForQuote,
    eventHours: number,
    guestNumber: number,
    hoursByServiceId?: Record<string, number>,
): number {
    if (service.pricingType === "PER_PERSON") return guestNumber;
    if (service.pricingType !== "PER_HOUR") return 1;
    if (!hoursByServiceId || !Object.prototype.hasOwnProperty.call(hoursByServiceId, service.id)) {
        return eventHours;
    }
    const chosen = hoursByServiceId[service.id];
    if (!Number.isInteger(chosen) || chosen < 0 || chosen > MAX_SERVICE_HOURS) {
        throw new HttpBadRequestError(SERVICE_HOURS_MESSAGE);
    }
    if (chosen === 0 && eventHours !== 0) {
        throw new HttpBadRequestError(SERVICE_HOURS_MESSAGE);
    }
    return chosen;
}
