import { HttpBadRequestError } from "../errors/errors-type/htttp-bad-request-error";
import { transformDate } from "./transform-date";
import { formatWallClockTime, wallClockDateIsoFromDate } from "./wall-clock-datetime";

type PeriodInput = {
    date?: string;
    startDay?: string;
    endDay?: string;
    startHour: string;
    endHour: string;
};

export function resolveProposalPeriod(input: PeriodInput) {
    const { date, startDay, endDay, startHour, endHour } = input;
    if (date !== undefined && startDay === undefined && endDay === undefined) {
        try {
            return { ...transformDate({ date, startHour, endHour }), nights: undefined };
        } catch {
            throw new HttpBadRequestError("Informe uma data e horários válidos.");
        }
    }

    const isoDay = /^\d{4}-\d{2}-\d{2}$/;
    if (date !== undefined || !startDay || !endDay || !isoDay.test(startDay) || !isoDay.test(endDay)) {
        throw new HttpBadRequestError("Informe as datas de check-in e checkout.");
    }

    const startDate = parseInstant(startDay, startHour);
    const endDate = parseInstant(endDay, endHour);
    if (endDate <= startDate) {
        throw new HttpBadRequestError("O checkout deve ser posterior ao check-in.");
    }

    const nights = (Date.parse(endDay) - Date.parse(startDay)) / 86_400_000;
    return { startDate, endDate, nights };
}

function parseInstant(day: string, hour: string): Date {
    const instant = new Date(`${day}T${hour}:00.000Z`);
    if (!/^\d{2}:\d{2}$/.test(hour) || !Number.isFinite(instant.getTime()) ||
        wallClockDateIsoFromDate(instant) !== day || formatWallClockTime(instant) !== hour) {
        throw new HttpBadRequestError("Informe datas e horários válidos para o pernoite.");
    }
    return instant;
}

export function requiresExplicitProposalPeriod(startDate: Date | null, endDate: Date | null): boolean {
    if (!startDate || !endDate || endDate <= startDate) return false;
    const legacy = transformDate({
        date: wallClockDateIsoFromDate(startDate),
        startHour: formatWallClockTime(startDate),
        endHour: formatWallClockTime(endDate),
    });
    return wallClockDateIsoFromDate(endDate) !== wallClockDateIsoFromDate(legacy.endDate);
}
