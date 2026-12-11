import { EventCategory } from "../../../functions/event-category";
import { yearStart } from "../../../functions/monthly-average-by-years";
import { reportPeriodRange } from "../../../functions/report-year-range";
import { ReportProposalWhere } from "../../../repositories/interface/proposal-repository-interface";
import { ReportEventCategoryFilter } from "../../../zod/venue/report-params-schema";

const DAY_MS = 24 * 60 * 60 * 1000;

export function reportEnvelope<T>(data: T, type: string) {
    return { success: true, message: "Sucesso", data, count: 1, type };
}

/** `NONE` filtra quem nao tem categoria; ausente nao filtra. */
export function reportCategoryWhere(filter: ReportEventCategoryFilter | undefined): { eventCategory?: EventCategory | null } {
    if (!filter) return {};
    return { eventCategory: filter === "NONE" ? null : filter };
}

/** Folga de um dia em cada ponta: o periodo local de `createdAt` e filtrado depois, em memoria. */
export function leadTimeWhere(venueId: string, year: number, filter?: ReportEventCategoryFilter, month?: number): ReportProposalWhere {
    const range = month === undefined
        ? { gte: new Date(yearStart(year).getTime() - DAY_MS), lt: new Date(yearStart(year + 1).getTime() + DAY_MS) }
        : reportPeriodRange(year, month);
    const createdAt = month === undefined
        ? range
        : { gte: new Date(range.gte.getTime() - DAY_MS), lt: new Date(range.lt.getTime() + DAY_MS) };
    return {
        venueId,
        createdAt,
        ...reportCategoryWhere(filter),
    };
}

/** Mesma populacao de `analysisByMonth` com aprovadas: `approved` e `startDate` no ano ou no mes. */
export function approvedInYearWhere(venueId: string, year: number, filter?: ReportEventCategoryFilter, month?: number): ReportProposalWhere {
    return {
        venueId,
        approved: true,
        startDate: reportPeriodRange(year, month),
        ...reportCategoryWhere(filter),
    };
}
