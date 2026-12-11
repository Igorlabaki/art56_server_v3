import { randomUUID } from "crypto";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import {
    applicablePreparationDates,
    preparationServices,
    type PreparationDate,
    type PreparationLine,
    type PreparationService,
} from "../../../functions/event-service-preparation";
import { PreparationConflictError, PreparationDisabledError } from "./errors";

export type ScaleContact = { contactId: string; position: number };

export type ScaleRecord = {
    id: string;
    venueId: string;
    proposalId: string;
    serviceId: string;
    dateEventId: string;
    cycle: number;
    version: number;
    baseVersion: number;
    activeKey: string | null;
    confirmedAt: string | null;
    confirmedByUserId: string | null;
    endedAt: string | null;
    contacts: ScaleContact[];
};

export type VenueContact = {
    id: string;
    venueId: string;
    type: string | null;
    name: string;
};

export type PreparationState = {
    proposal: { id: string; venueId: string; approved: boolean; updatedAt: string } | null;
    dates: PreparationDate[];
    lines: PreparationLine[];
    contacts: VenueContact[];
    scales: ScaleRecord[];
    indications: { proposalId: string; contactId: string }[];
    tasks: { id: string; status: string }[];
};

export function scaleKey(proposalId: string, serviceId: string, dateEventId: string) {
    return `${proposalId}:${serviceId}:${dateEventId}`;
}

export function sameContactSet(left: string[], right: string[]) {
    if (left.length !== right.length) return false;
    const a = [...left].sort();
    const b = [...right].sort();
    return a.every((id, index) => id === b[index]);
}

function clone<T>(value: T): T {
    return structuredClone(value);
}

function requireProposal(state: PreparationState) {
    if (!state.proposal) throw new HttpResourceNotFoundError("Orcamento");
    if (!state.proposal.approved) throw new PreparationDisabledError();
    return state.proposal;
}

function assertEligibleContacts(state: PreparationState, venueId: string, contactIds: string[]) {
    for (const contactId of contactIds) {
        const contact = state.contacts.find((item) => item.id === contactId);
        const allowed = contact?.type === "TEAM_MEMBER" || contact?.type === "SUPPLIER";
        if (!contact || contact.venueId !== venueId || !allowed) {
            throw new HttpBadRequestError("A equipe só aceita contatos deste espaço.");
        }
    }
}

function openScale(state: PreparationState, serviceId: string, dateEventId: string) {
    return state.scales.find((scale) => scale.serviceId === serviceId && scale.dateEventId === dateEventId && scale.activeKey && !scale.endedAt);
}

function ensureOpenScale(state: PreparationState, proposalId: string, venueId: string, serviceId: string, dateEventId: string) {
    const existing = openScale(state, serviceId, dateEventId);
    if (existing) return existing;
    const cycle = state.scales
        .filter((scale) => scale.serviceId === serviceId && scale.dateEventId === dateEventId)
        .reduce((max, scale) => Math.max(max, scale.cycle), 0) + 1;
    const created: ScaleRecord = {
        id: randomUUID(),
        venueId,
        proposalId,
        serviceId,
        dateEventId,
        cycle,
        version: 0,
        baseVersion: 0,
        activeKey: scaleKey(proposalId, serviceId, dateEventId),
        confirmedAt: null,
        confirmedByUserId: null,
        endedAt: null,
        contacts: [],
    };
    state.scales.push(created);
    return created;
}

export function saveTeam(state: PreparationState, input: { serviceId: string; dateEventId: string; contactIds: string[] }): PreparationState {
    const next = clone(state);
    const proposal = requireProposal(next);
    const applicable = applicablePreparationDates(next.dates);
    if (!applicable.some((date) => date.id === input.dateEventId)) {
        throw new HttpBadRequestError("Essa data não entra na escala.");
    }
    if (!next.lines.some((line) => line.serviceId === input.serviceId)) {
        throw new HttpBadRequestError("Esse serviço não está no evento.");
    }
    const contactIds = [...new Set(input.contactIds)];
    assertEligibleContacts(next, proposal.venueId, contactIds);
    const scale = ensureOpenScale(next, proposal.id, proposal.venueId, input.serviceId, input.dateEventId);
    scale.baseVersion = scale.version;
    const currentIds = scale.contacts.map((contact) => contact.contactId);
    if (!sameContactSet(currentIds, contactIds)) {
        scale.version += 1;
        scale.confirmedAt = null;
        scale.confirmedByUserId = null;
    }
    scale.contacts = contactIds.map((contactId, position) => ({ contactId, position }));
    return next;
}

export function confirmTeam(state: PreparationState, input: {
    serviceId: string;
    dateEventIds: string[];
    contactIds: string[];
    versions: Record<string, number>;
    userId: string;
    confirmedAt?: string;
}): PreparationState {
    if (input.contactIds.length === 0) {
        throw new HttpBadRequestError("Confirmar exige ao menos um contato.");
    }
    const next = clone(state);
    const proposal = requireProposal(next);
    const contactIds = [...new Set(input.contactIds)];
    assertEligibleContacts(next, proposal.venueId, contactIds);
    const applicable = new Set(applicablePreparationDates(next.dates).map((date) => date.id));
    const scales = input.dateEventIds.map((dateEventId) => {
        if (!applicable.has(dateEventId)) throw new HttpBadRequestError("Essa data não entra na escala.");
        return openScale(next, input.serviceId, dateEventId);
    });
    const missing = scales.some((scale) => !scale);
    const conflicts = scales.flatMap((scale) => {
        if (!scale) return [];
        const currentIds = scale.contacts.map((contact) => contact.contactId);
        const version = input.versions[scale.dateEventId];
        if (version === scale.version && sameContactSet(currentIds, contactIds)) return [];
        return [{ dateEventId: scale.dateEventId, contactIds: currentIds, version: scale.version }];
    });
    if (missing || conflicts.length > 0) {
        throw new PreparationConflictError(conflicts.length > 0 ? conflicts : input.dateEventIds.map((dateEventId) => ({
            dateEventId,
            contactIds: [],
            version: 0,
        })));
    }
    const stampedAt = input.confirmedAt ?? new Date().toISOString();
    for (const scale of scales) {
        if (!scale || scale.confirmedAt) continue;
        scale.baseVersion = scale.version;
        scale.confirmedAt = stampedAt;
        scale.confirmedByUserId = input.userId;
    }
    return next;
}

export function confirmationCount(state: PreparationState, serviceId: string) {
    const applicable = applicablePreparationDates(state.dates);
    const confirmed = applicable.filter((date) => {
        const scale = openScale(state, serviceId, date.id);
        return Boolean(scale?.confirmedAt && scale.contacts.length > 0);
    });
    return { confirmed: confirmed.length, applicable: applicable.length };
}

export function reconcileScales(state: PreparationState, endedAt = new Date().toISOString()): PreparationState {
    const next = clone(state);
    const proposal = next.proposal;
    if (!proposal) return next;
    const services = preparationServices(next.lines);
    const applicable = proposal.approved ? applicablePreparationDates(next.dates) : [];
    const wanted = new Set(services.flatMap((service) => applicable.map((date) => `${service.serviceId}:${date.id}`)));
    for (const scale of next.scales) {
        if (!scale.activeKey || scale.endedAt) continue;
        if (!wanted.has(`${scale.serviceId}:${scale.dateEventId}`)) {
            scale.activeKey = null;
            scale.endedAt = endedAt;
        }
    }
    if (proposal.approved) {
        for (const service of services) {
            for (const date of applicable) {
                ensureOpenScale(next, proposal.id, proposal.venueId, service.serviceId, date.id);
            }
        }
    }
    for (const scale of next.scales) {
        if (!scale.activeKey || !scale.confirmedAt) continue;
        const visible = scale.contacts.every((item) => {
            const contact = next.contacts.find((candidate) => candidate.id === item.contactId);
            return contact && contact.venueId === proposal.venueId && (contact.type === "TEAM_MEMBER" || contact.type === "SUPPLIER");
        });
        if (!visible) {
            scale.confirmedAt = null;
            scale.confirmedByUserId = null;
        }
    }
    return next;
}

export type PreparationDateView = {
    dateEventId: string;
    startDate: string;
    endDate: string;
    type: string;
    contactIds: string[];
    contacts: { id: string; name: string; type: string | null }[];
    version: number;
    confirmed: boolean;
};

export type PreparationServiceView = PreparationService & {
    pending: boolean;
    confirmedDates: number;
    applicableDates: number;
    dates: PreparationDateView[];
};

export type PreparationView = {
    enabled: boolean;
    reason?: "not-event" | "no-operational-date";
    services: PreparationServiceView[];
};

export function presentPreparation(state: PreparationState): { state: PreparationState; view: PreparationView } {
    const reconciled = reconcileScales(state);
    if (!reconciled.proposal?.approved) {
        return { state: reconciled, view: { enabled: false, reason: "not-event", services: [] } };
    }
    const dates = applicablePreparationDates(reconciled.dates);
    const services = preparationServices(reconciled.lines).map((service) => {
        const serviceDates = dates.map((date) => {
            const scale = openScale(reconciled, service.serviceId, date.id);
            const contactIds = scale?.contacts.map((contact) => contact.contactId) ?? [];
            const visibleContacts = contactIds.map((id) => reconciled.contacts.find((contact) => contact.id === id));
            const confirmed = Boolean(scale?.confirmedAt) && visibleContacts.every((contact) => contact && (contact.type === "TEAM_MEMBER" || contact.type === "SUPPLIER"));
            return {
                dateEventId: date.id,
                startDate: date.startDate.toISOString(),
                endDate: date.endDate.toISOString(),
                type: date.type,
                contactIds,
                contacts: visibleContacts.flatMap((contact) => contact ? [{ id: contact.id, name: contact.name, type: contact.type }] : []),
                version: scale?.version ?? 0,
                confirmed,
            };
        });
        const confirmedDates = serviceDates.filter((date) => date.confirmed).length;
        return {
            ...service,
            pending: dates.length > 0 && confirmedDates < dates.length,
            confirmedDates,
            applicableDates: dates.length,
            dates: serviceDates,
        };
    });
    return {
        state: reconciled,
        view: {
            enabled: true,
            ...(dates.length === 0 ? { reason: "no-operational-date" as const } : {}),
            services,
        },
    };
}
