import { PersonType, PrismaClient, VenueEventPendenciesSettings } from "@prisma/client";
import { closingDateTypes } from "../partners/reconcile";
import { defaultEventPendencySettings, evaluateEventPendencies, eventPendencyClock, eventPendencyMonthRange, withinEventPendencyWindow } from "./rules";

type Scope = { month: string } | { proposalId: string; dateEventId?: string };

export async function readEventPendencySettings(db: PrismaClient, venueId: string) {
    const row = await db.venueEventPendenciesSettings.findUnique({ where: { venueId } });
    if (!row) return defaultEventPendencySettings;
    return serializeEventPendencySettings(row);
}

export function serializeEventPendencySettings(row: VenueEventPendenciesSettings) {
    const { venueId: _venueId, leadDays, ...settings } = row;
    return { ...settings, leadDays: Number(leadDays) };
}

export async function readEventPendencies(db: PrismaClient, venueId: string, rights: Set<string>, scope: Scope, now = new Date()) {
    const { dayNumber, ...clock } = eventPendencyClock(now);
    const prefs = await readEventPendencySettings(db, venueId);
    const attendance = rights.has("VIEW_PROPOSAL_ATTENDANCE_LIST");
    const settings = {
        ...prefs,
        warnGuests: attendance && prefs.warnGuests,
        warnWorkers: attendance && prefs.warnWorkers,
        warnSchedule: rights.has("VIEW_PROPOSAL_SCHEDULE") && prefs.warnSchedule,
        warnContract: prefs.warnContract && (rights.has("VIEW_PROPOSAL_DOCUMENTS") || rights.has("EDIT_PROPOSAL_DOCUMENTS")),
        warnPayment: prefs.warnPayment && (rights.has("VIEW_PROPOSAL_PAYMENTS") || rights.has("EDIT_PROPOSAL_PAYMENTS")),
    };
    const canReadServices = rights.has("VIEW_PROPOSAL_INFO");
    const range = "month" in scope ? eventPendencyMonthRange(scope.month) : undefined;
    const events = await db.dateEvent.findMany({
        where: {
            venueId, type: { in: closingDateTypes }, proposal: { is: { venueId, approved: true } },
            ...(range && { startDate: { lt: range.until }, endDate: { gte: range.from } }),
            ...("proposalId" in scope && { proposalId: scope.proposalId, id: scope.dateEventId }),
        },
        select: { id: true, startDate: true, endDate: true, proposal: { select: { id: true, guestNumber: true, totalAmount: settings.warnPayment } } },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
    });
    const candidates = events.filter(event => withinEventPendencyWindow(event.startDate, event.endDate, dayNumber, settings.leadDays));
    const proposalIds = [...new Set(candidates.flatMap(event => event.proposal ? [event.proposal.id] : []))];
    if (!proposalIds.length) return { ...clock, dates: [] };

    const peopleTypes: PersonType[] = [];
    if (settings.warnGuests) peopleTypes.push("GUEST");
    if (settings.warnWorkers) peopleTypes.push("WORKER");
    const [people, schedules, services, contracts, payments] = await Promise.all([
        peopleTypes.length ? db.person.groupBy({
            by: ["proposalId", "type"], where: { proposalId: { in: proposalIds }, type: { in: peopleTypes } }, _count: { _all: true },
        }) : [],
        settings.warnSchedule ? db.schedule.groupBy({
            by: ["proposalId"], where: { proposalId: { in: proposalIds } },
        }) : [],
        canReadServices ? db.proposalService.findMany({
            where: { proposalId: { in: proposalIds }, service: { is: { venueId, warnWhenTeamMissing: true } } },
            select: { proposalId: true, serviceId: true, serviceName: true, service: { select: { name: true } } },
            orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
        }) : [],
        settings.warnContract ? db.document.groupBy({
            by: ["proposalId"], where: { proposalId: { in: proposalIds }, paymentId: null, isSignedContract: true },
        }) : [],
        settings.warnPayment ? db.payment.findMany({
            where: { venueId, proposalId: { in: proposalIds } }, select: { proposalId: true, amount: true },
        }) : [],
    ]);
    const scales = services.length ? await db.eventServiceScale.findMany({
        where: {
            venueId, proposalId: { in: proposalIds }, dateEventId: { in: candidates.map(event => event.id) },
            serviceId: { in: [...new Set(services.map(service => service.serviceId))] },
            activeKey: { not: null }, endedAt: null, contacts: { some: {} },
        },
        select: { proposalId: true, dateEventId: true, serviceId: true },
    }) : [];
    const assigned = new Set(scales.map(row => JSON.stringify([row.proposalId, row.dateEventId, row.serviceId])));
    const scheduled = new Set(schedules.map(row => row.proposalId));
    const signed = new Set(contracts.map(row => row.proposalId));
    const paidByProposal = new Map<string, number>();
    for (const payment of payments) {
        const paidCents = paidByProposal.get(payment.proposalId) ?? 0;
        paidByProposal.set(payment.proposalId, paidCents + Math.round(payment.amount * 100));
    }
    const counts = new Map(people.map(row => [`${row.proposalId}:${row.type}`, row._count._all]));
    type ServiceLabel = { name: string; savedName?: string };
    const servicesByProposal = new Map<string, Map<string, ServiceLabel>>();
    for (const row of services) {
        const byService = servicesByProposal.get(row.proposalId) ?? new Map<string, ServiceLabel>();
        const entry = byService.get(row.serviceId) ?? { name: row.service.name.trim() };
        entry.savedName ||= row.serviceName?.trim() || undefined;
        byService.set(row.serviceId, entry);
        servicesByProposal.set(row.proposalId, byService);
    }

    const dates = candidates.flatMap(event => {
        if (!event.proposal) return [];
        const { id: proposalId, guestNumber } = event.proposal;
        const missingServices = [...(servicesByProposal.get(proposalId) ?? [])]
            .filter(([id]) => !assigned.has(JSON.stringify([proposalId, event.id, id])))
            .map(([serviceId, entry]) => ({ serviceId, name: entry.savedName || entry.name }))
            .sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.serviceId.localeCompare(b.serviceId));
        const items = evaluateEventPendencies(settings, {
            expected: guestNumber > 0 ? guestNumber : null,
            guests: counts.get(`${proposalId}:GUEST`) ?? 0,
            workers: counts.get(`${proposalId}:WORKER`) ?? 0,
            hasSchedule: scheduled.has(proposalId), services: missingServices,
            hasSignedContract: settings.warnContract ? signed.has(proposalId) : undefined,
            payment: settings.warnPayment ? {
                totalCents: Math.round(event.proposal.totalAmount * 100), paidCents: paidByProposal.get(proposalId) ?? 0,
            } : undefined,
        });
        return items.length ? [{ dateEventId: event.id, proposalId, startDate: event.startDate, items }] : [];
    });
    return { ...clock, dates };
}
