import { closingDateTypes } from "../use-cases/partners/reconcile";

const closingTypes = new Set<string>(closingDateTypes);

export type PreparationDate = {
    id: string;
    type: string;
    startDate: Date;
    endDate: Date;
};

export type PreparationLine = {
    lineId: string;
    serviceId: string;
    serviceName: string | null;
    catalogName: string;
};

export type PreparationSnapshot = {
    approved: boolean;
    dates: PreparationDate[];
    lines: PreparationLine[];
    previousServiceIds?: string[];
};

export type PreparationService = {
    serviceId: string;
    name: string;
};

export type PreparationDescription = {
    enabled: boolean;
    dates: PreparationDate[];
    services: PreparationService[];
    keptServiceIds: string[];
    withdrawnServiceIds: string[];
    addedServiceIds: string[];
};

export function approvedFromClosingDates(dates: PreparationDate[]): boolean {
    return dates.some((date) => closingTypes.has(date.type));
}

export function applicablePreparationDates(dates: PreparationDate[]): PreparationDate[] {
    return dates.filter((date) => closingTypes.has(date.type));
}

export function preparationServices(lines: PreparationLine[]): PreparationService[] {
    const byService = new Map<string, PreparationService>();
    for (const line of lines) {
        if (byService.has(line.serviceId)) continue;
        const named = line.serviceName?.trim();
        byService.set(line.serviceId, {
            serviceId: line.serviceId,
            name: named ? named : line.catalogName,
        });
    }
    return [...byService.values()];
}

export function describePreparation(input: PreparationSnapshot): PreparationDescription {
    const currentIds = [...new Set(input.lines.map((line) => line.serviceId))];
    const previous = input.previousServiceIds ?? currentIds;
    const current = new Set(currentIds);
    const before = new Set(previous);
    if (!input.approved) {
        return {
            enabled: false,
            dates: [],
            services: [],
            keptServiceIds: [],
            withdrawnServiceIds: [],
            addedServiceIds: [],
        };
    }
    return {
        enabled: true,
        dates: applicablePreparationDates(input.dates),
        services: preparationServices(input.lines),
        keptServiceIds: previous.filter((id) => current.has(id)),
        withdrawnServiceIds: previous.filter((id) => !current.has(id)),
        addedServiceIds: currentIds.filter((id) => !before.has(id)),
    };
}
