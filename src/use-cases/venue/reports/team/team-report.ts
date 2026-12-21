import type { PrismaClient } from "@prisma/client";
import { reportYearRange } from "../../../../functions/report-year-range";
import { proposalListRange, wallClockDateIsoFromDate, wallClockTodayIso } from "../../../../functions/wall-clock-datetime";
import { closingDateTypes } from "../../../partners/reconcile";

type Scope = { venueId: string; year: number; month?: number };
type DetailFilter = { userId: string; serviceId?: string };
type Service = { serviceId: string; name: string };
export type TeamAssignment = {
    userId: string;
    userName: string;
    dateEventId: string;
    startDate: Date;
    title: string;
    service: Service;
    eventServiceName: string;
};

export function teamReportRange(scope: Pick<Scope, "year" | "month">, now: Date) {
    const monthRange = proposalListRange(scope);
    const range = monthRange && monthRange !== "invalid-day" ? monthRange : reportYearRange(scope.year);
    const today = new Date(wallClockTodayIso(now));
    return { gte: range.gte, lt: range.lt < today ? range.lt : today };
}

export async function readTeamAssignments(
    db: Pick<PrismaClient, "dateEvent" | "eventServiceScale" | "proposalService" | "user">,
    scope: Scope,
    filter?: DetailFilter,
    now = new Date(),
): Promise<TeamAssignment[]> {
    const { venueId } = scope;
    const range = teamReportRange(scope, now);
    if (range.gte >= range.lt) return [];

    const dateWhere = { venueId, type: { in: closingDateTypes }, startDate: range };
    const proposalWhere = { venueId, approved: true, dateEvents: { some: dateWhere } };
    const contactWhere = { venueId, type: "TEAM_MEMBER" as const, linkedUserId: filter?.userId ?? { not: null } };
    const [dates, scales, lines] = await Promise.all([
        db.dateEvent.findMany({
            where: { ...dateWhere, proposal: { venueId, approved: true } },
            select: { id: true, proposalId: true, startDate: true, title: true },
        }),
        db.eventServiceScale.findMany({
            where: {
                venueId, activeKey: { not: null }, endedAt: null, confirmedAt: { not: null },
                serviceId: filter?.serviceId, proposal: proposalWhere,
                contacts: { some: { contact: contactWhere } },
            },
            select: {
                dateEventId: true, proposalId: true, serviceId: true,
                contacts: { where: { contact: contactWhere }, select: { contact: { select: { linkedUserId: true } } } },
            },
        }),
        db.proposalService.findMany({
            where: { proposal: proposalWhere, serviceId: filter?.serviceId, service: { venueId } },
            orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
            select: { proposalId: true, serviceId: true, serviceName: true, service: { select: { name: true } } },
        }),
    ]);

    const datesById = new Map(dates.map(date => [date.id, date]));
    const servicesByProposal = new Map<string, Map<string, { name: string; savedName?: string }>>();
    for (const line of lines) {
        const services = servicesByProposal.get(line.proposalId) ?? new Map<string, { name: string; savedName?: string }>();
        const entry = services.get(line.serviceId) ?? { name: line.service.name };
        entry.savedName ||= line.serviceName?.trim() || undefined;
        services.set(line.serviceId, entry);
        servicesByProposal.set(line.proposalId, services);
    }

    const candidates = scales.flatMap(scale => {
        const date = datesById.get(scale.dateEventId);
        const service = servicesByProposal.get(scale.proposalId)?.get(scale.serviceId);
        if (!date || date.proposalId !== scale.proposalId || !service) return [];
        return scale.contacts.flatMap(({ contact: { linkedUserId } }) => linkedUserId ? [{
            userId: linkedUserId, dateEventId: date.id, startDate: date.startDate, title: date.title,
            service: { serviceId: scale.serviceId, name: service.name },
            eventServiceName: service.savedName ?? service.name,
        }] : []);
    });
    const userIds = [...new Set(candidates.map(candidate => candidate.userId))];
    if (!userIds.length) return [];
    const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true } });
    const names = new Map(users.map(user => [user.id, user.username]));
    const unique = new Map<string, TeamAssignment>();
    for (const candidate of candidates) {
        const userName = names.get(candidate.userId);
        if (userName === undefined) continue;
        const key = JSON.stringify([candidate.userId, candidate.dateEventId, candidate.service.serviceId]);
        unique.set(key, { ...candidate, userName });
    }
    return [...unique.values()];
}

const compareNames = (left: string, right: string) => left.localeCompare(right, "pt-BR");
const compareServices = (left: Service, right: Service) =>
    compareNames(left.name, right.name) || left.serviceId.localeCompare(right.serviceId);

export function buildTeamReport(assignments: TeamAssignment[], serviceId?: string) {
    const available = new Map<string, Service>();
    const columns = new Map<string, Service>();
    const users = new Map<string, { userName: string; days: Set<string>; assignments: number; services: Map<string, number> }>();
    const weekdays = Array.from({ length: 7 }, () => 0);
    let totalAssignments = 0;

    for (const assignment of assignments) {
        const { userId, userName, startDate, service } = assignment;
        available.set(service.serviceId, service);
        if (serviceId && serviceId !== service.serviceId) continue;
        columns.set(service.serviceId, service);
        const user = users.get(userId) ?? { userName, days: new Set<string>(), assignments: 0, services: new Map<string, number>() };
        user.days.add(wallClockDateIsoFromDate(startDate));
        user.assignments++;
        user.services.set(service.serviceId, (user.services.get(service.serviceId) ?? 0) + 1);
        users.set(userId, user);
        weekdays[(startDate.getUTCDay() + 6) % 7]++;
        totalAssignments++;
    }

    const rows = [...users].map(([userId, user]) => ({
        userId, userName: user.userName, scheduledDays: user.days.size,
        assignments: user.assignments, serviceCounts: Object.fromEntries(user.services),
    })).sort((left, right) => right.scheduledDays - left.scheduledDays ||
        compareNames(left.userName, right.userName) || left.userId.localeCompare(right.userId));

    return {
        availableServices: [...available.values()].sort(compareServices),
        columns: [...columns.values()].sort(compareServices),
        summary: {
            users: rows.length, peopleDays: rows.reduce((total, row) => total + row.scheduledDays, 0),
            assignments: totalAssignments, services: columns.size,
        },
        weekdays,
        rows,
    };
}

export function buildTeamUserDates(assignments: TeamAssignment[]) {
    const dates = new Map<string, { dateEventId: string; startDate: Date; title: string; services: Service[] }>();
    for (const { dateEventId, startDate, title, service, eventServiceName } of assignments) {
        const date = dates.get(dateEventId) ?? { dateEventId, startDate, title, services: [] };
        date.services.push({ serviceId: service.serviceId, name: eventServiceName });
        dates.set(dateEventId, date);
    }
    return [...dates.values()]
        .sort((left, right) => right.startDate.getTime() - left.startDate.getTime() || left.dateEventId.localeCompare(right.dateEventId))
        .map(({ startDate, services, ...date }) => ({
            ...date, day: wallClockDateIsoFromDate(startDate), services: services.sort(compareServices),
        }));
}
