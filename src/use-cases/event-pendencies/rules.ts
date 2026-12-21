import { civilDayNumber, localDateParts, shiftCivilDay, zonedMidnight } from "../../functions/local-date";
import { wallClockDateIsoFromDate } from "../../functions/wall-clock-datetime";

export const defaultEventPendencySettings = {
    leadDays: 7, warnGuests: true, warnWorkers: true, warnSchedule: true, warnContract: false, warnPayment: false,
};
export type EventPendencySettings = typeof defaultEventPendencySettings;

export type EventPendency =
    | { kind: "GUEST_LIST_EMPTY" | "WORKERS_MISSING" | "SCHEDULE_MISSING" | "SIGNED_CONTRACT_MISSING" | "PAYMENT_MISSING" }
    | { kind: "PAYMENT_BALANCE_DUE"; remainingCents: number }
    | { kind: "GUEST_LIST_INCOMPLETE"; registered: number; expected: number; missing: number }
    | { kind: "SERVICE_TEAM_MISSING"; serviceId: string; name: string };

function wallClockDayNumber(date: Date) {
    return civilDayNumber({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
}

export function eventPendencyClock(now: Date) {
    const today = localDateParts(now);
    const tomorrow = shiftCivilDay(today.year, today.month, today.day, 1);
    return {
        dayNumber: civilDayNumber(today),
        checkedAt: now.toISOString(),
        asOfDay: wallClockDateIsoFromDate(new Date(Date.UTC(today.year, today.month - 1, today.day))),
        recheckAt: zonedMidnight(tomorrow.year, tomorrow.month, tomorrow.day).toISOString(),
    };
}

export function withinEventPendencyWindow(start: Date, end: Date, today: number, leadDays: number) {
    return wallClockDayNumber(start) - today <= leadDays && today <= wallClockDayNumber(end);
}

export function eventPendencyMonthRange(month: string) {
    const first = new Date(`${month}-01T00:00:00.000Z`);
    const from = new Date(first);
    from.setUTCDate(from.getUTCDate() - from.getUTCDay());
    const until = new Date(first);
    until.setUTCMonth(until.getUTCMonth() + 1, 0);
    until.setUTCDate(until.getUTCDate() + 7 - until.getUTCDay());
    return { from, until };
}

export function evaluateEventPendencies(
    settings: EventPendencySettings,
    facts: {
        guests: number; expected: number | null; workers: number; hasSchedule: boolean;
        services: { serviceId: string; name: string }[];
        hasSignedContract?: boolean; payment?: { totalCents: number; paidCents: number };
    },
): EventPendency[] {
    const items: EventPendency[] = [];
    if (settings.warnGuests) {
        if (facts.guests === 0) items.push({ kind: "GUEST_LIST_EMPTY" });
        else if (facts.expected !== null && facts.guests < facts.expected) {
            items.push({ kind: "GUEST_LIST_INCOMPLETE", registered: facts.guests, expected: facts.expected, missing: facts.expected - facts.guests });
        }
    }
    if (settings.warnWorkers && facts.workers === 0) items.push({ kind: "WORKERS_MISSING" });
    if (settings.warnSchedule && !facts.hasSchedule) items.push({ kind: "SCHEDULE_MISSING" });
    for (const service of facts.services) items.push({ kind: "SERVICE_TEAM_MISSING", ...service });
    if (settings.warnContract && facts.hasSignedContract === false) items.push({ kind: "SIGNED_CONTRACT_MISSING" });
    const payment = facts.payment;
    if (settings.warnPayment && payment && payment.totalCents > 0 && payment.paidCents < payment.totalCents) {
        items.push(payment.paidCents > 0
            ? { kind: "PAYMENT_BALANCE_DUE", remainingCents: payment.totalCents - payment.paidCents }
            : { kind: "PAYMENT_MISSING" });
    }
    return items;
}
