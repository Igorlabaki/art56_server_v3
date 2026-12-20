import { DateEventType } from "@prisma/client";
import { closingDateTypes } from "../use-cases/partners/reconcile";

export type PreparationLine = {
    serviceId: string;
    serviceName?: string | null;
    catalogName?: string | null;
};

export type PreparationDateInput = {
    id: string;
    type: DateEventType;
    startDate: Date;
    endDate: Date;
};

export type PreparationPlan = {
    enabled: boolean;
    reason?: "not-event" | "no-operational-date";
    dates: PreparationDateInput[];
    services: { serviceId: string; name: string }[];
};

export function planEventServicePreparation(input: {
    approved: boolean;
    paid?: boolean;
    commercialStart?: Date;
    dates: PreparationDateInput[];
    lines: PreparationLine[];
}): PreparationPlan {
    if (!input.approved) {
        return { enabled: false, reason: "not-event", dates: [], services: [] };
    }
    const dates = input.dates.filter((date) => closingDateTypes.includes(date.type));
    const services = preparationServicesFromLines(input.lines);
    if (!dates.length) {
        return { enabled: false, reason: "no-operational-date", dates: [], services };
    }
    return { enabled: true, dates, services };
}

export function preparationServicesFromLines(lines: PreparationLine[]) {
    const grouped = new Map<string, PreparationLine[]>();
    for (const line of lines) {
        const current = grouped.get(line.serviceId) ?? [];
        current.push(line);
        grouped.set(line.serviceId, current);
    }
    return [...grouped.entries()].map(([serviceId, group]) => ({
        serviceId,
        name: displayName(group),
    }));
}

function displayName(lines: PreparationLine[]) {
    for (const line of lines) {
        const named = line.serviceName?.trim();
        if (named) return named;
    }
    for (const line of lines) {
        const catalog = line.catalogName?.trim();
        if (catalog) return catalog;
    }
    return "";
}
