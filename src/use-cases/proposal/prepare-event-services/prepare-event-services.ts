import { DateEventType } from "@prisma/client";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { planEventServicePreparation, type PreparationDateInput, type PreparationLine } from "../../../functions/event-service-preparation";
import { ProposalQuoteAuthorizer, type PermissionDenial } from "../proposal-quote-authorizer";

export class PreparationConflictError extends Error {
    statusCode = 409;
    name = "Conflito";
    current: { dateEventId: string; contactIds: string[]; version: number }[];

    constructor(current: { dateEventId: string; contactIds: string[]; version: number }[]) {
        super("A equipe desta data já mudou.");
        this.current = current;
    }
}

export type PreparationProposal = {
    id: string;
    venueId: string;
    approved: boolean;
    updatedAt: Date;
};

export type PreparationLineRow = {
    serviceId: string;
    serviceName: string | null;
    catalogName: string | null;
};

export type StoredScale = {
    id: string;
    venueId: string;
    proposalId: string;
    serviceId: string;
    dateEventId: string;
    cycle: number;
    version: number;
    activeKey: string | null;
    confirmedAt: Date | null;
    confirmedByUserId: string | null;
    endedAt: Date | null;
    contactIds: string[];
};

export type PreparationContactRow = {
    id: string;
    name: string;
    type: string | null;
    venueId: string;
};

export interface PreparationStore {
    getProposal(proposalId: string): Promise<PreparationProposal | null>;
    lines(proposalId: string): Promise<PreparationLineRow[]>;
    dates(proposalId: string): Promise<PreparationDateInput[]>;
    scales(proposalId: string): Promise<StoredScale[]>;
    saveScale(scale: StoredScale): Promise<void>;
    updateScales(changes: { before: StoredScale; after: StoredScale }[]): Promise<boolean>;
    contacts(venueId: string, ids: string[]): Promise<PreparationContactRow[]>;
}

export type PreparationDateView = {
    dateEventId: string;
    startDate: Date;
    endDate: Date;
    type: DateEventType;
    contactIds: string[];
    contacts: { id: string; name: string; type: string | null }[];
    version: number;
    confirmed: boolean;
};

export type PreparationServiceView = {
    serviceId: string;
    name: string;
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

const READ_DENIAL: PermissionDenial = {
    log: "[event-service-preparation] leitura negada",
    message: "Você não tem permissão para ver este orçamento.",
};

const WRITE_DENIAL: PermissionDenial = {
    log: "[event-service-preparation] gravacao negada",
    message: "Você não tem permissão para preparar este evento.",
};

const ASSIGNABLE = new Set(["TEAM_MEMBER", "SUPPLIER"]);

export function scaleActiveKey(proposalId: string, serviceId: string, dateEventId: string) {
    return `${proposalId}:${serviceId}:${dateEventId}`;
}

function sameSet(left: string[], right: string[]) {
    if (left.length !== right.length) return false;
    const a = [...left].sort();
    const b = [...right].sort();
    return a.every((id, index) => id === b[index]);
}

function assertIds(ids: string[]) {
    if (new Set(ids).size !== ids.length) throw new HttpBadRequestError("A equipe não pode repetir a mesma pessoa.");
}

async function assignable(store: PreparationStore, venueId: string, ids: string[]) {
    assertIds(ids);
    if (!ids.length) return;
    const found = await store.contacts(venueId, ids);
    const byId = new Map(found.map((contact) => [contact.id, contact]));
    if (ids.some((id) => {
        const contact = byId.get(id);
        return !contact || contact.venueId !== venueId || !ASSIGNABLE.has(contact.type ?? "");
    })) {
        throw new HttpBadRequestError("A equipe precisa ser do espaço e ser equipe ou parceiro.");
    }
}

async function proposalOf(store: PreparationStore, proposalId: string) {
    const proposal = await store.getProposal(proposalId);
    if (!proposal) throw new HttpResourceNotFoundError("Orcamento");
    return proposal;
}

export async function reconcilePreparation(store: PreparationStore, proposalId: string, now: Date, ids: () => string) {
    const proposal = await proposalOf(store, proposalId);
    const [lines, dates, existing] = await Promise.all([
        store.lines(proposalId),
        store.dates(proposalId),
        store.scales(proposalId),
    ]);
    const plan = planEventServicePreparation({
        approved: proposal.approved,
        dates,
        lines: lines.map(toLine),
    });
    const applicable = new Set<string>();
    if (proposal.approved) {
        for (const service of plan.services) {
            for (const date of plan.dates) applicable.add(scaleActiveKey(proposal.id, service.serviceId, date.id));
        }
    }
    for (const scale of existing) {
        if (!scale.activeKey || scale.endedAt) continue;
        if (!applicable.has(scale.activeKey)) {
            await store.updateScales([{ before: scale, after: { ...scale, activeKey: null, endedAt: now, version: scale.version + 1 } }]);
            continue;
        }
        if (scale.confirmedAt && await hidesSomeone(store, proposal.venueId, scale.contactIds)) {
            const after = { ...scale, confirmedAt: null, confirmedByUserId: null, version: scale.version + 1 };
            await store.updateScales([{ before: scale, after }]);
        }
    }
    if (!proposal.approved) return;
    const openKeys = new Set(existing.filter((scale) => scale.activeKey && !scale.endedAt).map((scale) => scale.activeKey));
    for (const key of applicable) {
        if (openKeys.has(key)) continue;
        const [, serviceId, dateEventId] = key.split(":");
        const previous = existing.filter((scale) => scale.serviceId === serviceId && scale.dateEventId === dateEventId);
        const cycle = previous.reduce((max, scale) => Math.max(max, scale.cycle), 0) + 1;
        const created: StoredScale = {
            id: ids(),
            venueId: proposal.venueId,
            proposalId: proposal.id,
            serviceId,
            dateEventId,
            cycle,
            version: previous.reduce((max, scale) => Math.max(max, scale.version), -1) + 1,
            activeKey: key,
            confirmedAt: null,
            confirmedByUserId: null,
            endedAt: null,
            contactIds: [],
        };
        existing.push(created);
        await store.saveScale(created);
    }
}

async function hidesSomeone(store: PreparationStore, venueId: string, ids: string[]) {
    if (!ids.length) return false;
    const found = await store.contacts(venueId, ids);
    const byId = new Map(found.map((contact) => [contact.id, contact]));
    return ids.some((id) => {
        const contact = byId.get(id);
        return !contact || contact.venueId !== venueId || !ASSIGNABLE.has(contact.type ?? "");
    });
}

export async function preparationView(store: PreparationStore, proposalId: string): Promise<PreparationView> {
    const proposal = await proposalOf(store, proposalId);
    const [lines, dates, scales] = await Promise.all([
        store.lines(proposalId),
        store.dates(proposalId),
        store.scales(proposalId),
    ]);
    const plan = planEventServicePreparation({
        approved: proposal.approved,
        dates,
        lines: lines.map(toLine),
    });
    if (!proposal.approved) return { enabled: false, reason: "not-event", services: [] };
    const open = scales.filter((scale) => scale.activeKey && !scale.endedAt);
    const known = await store.contacts(proposal.venueId, [...new Set(open.flatMap((scale) => scale.contactIds))]);
    const byId = new Map(known.map((contact) => [contact.id, contact]));
    const services = plan.services.map((service) => {
        const serviceDates = plan.dates.map((date) => {
            const scale = open.find((item) => item.serviceId === service.serviceId && item.dateEventId === date.id);
            const contactIds = scale?.contactIds ?? [];
            return {
                dateEventId: date.id,
                startDate: date.startDate,
                endDate: date.endDate,
                type: date.type,
                contactIds,
                contacts: contactIds.flatMap((id) => {
                    const contact = byId.get(id);
                    return contact ? [{ id: contact.id, name: contact.name, type: contact.type }] : [];
                }),
                version: scale?.version ?? 0,
                confirmed: Boolean(scale?.confirmedAt),
            };
        });
        const applicableDates = serviceDates.length;
        const confirmedDates = serviceDates.filter((date) => date.confirmed).length;
        return {
            serviceId: service.serviceId,
            name: service.name,
            pending: applicableDates > 0 && confirmedDates < applicableDates,
            confirmedDates,
            applicableDates,
            dates: serviceDates,
        };
    });
    return { enabled: plan.enabled, ...(plan.reason ? { reason: plan.reason } : {}), services };
}

async function guarded(store: PreparationStore, proposalId: string, work: () => Promise<PreparationView>) {
    const before = (await proposalOf(store, proposalId)).updatedAt.getTime();
    const view = await work();
    const after = (await proposalOf(store, proposalId)).updatedAt.getTime();
    if (before !== after) throw new HttpBadRequestError("A preparação não pode alterar o orçamento.");
    return view;
}

export async function savePreparationDate(
    store: PreparationStore,
    input: { proposalId: string; serviceId: string; dateEventId: string; contactIds: string[]; version?: number },
    now: Date,
    ids: () => string,
) {
    const proposal = await proposalOf(store, input.proposalId);
    if (!proposal.approved) throw new HttpBadRequestError("Orçamento não aprovado não grava escala.");
    await assignable(store, proposal.venueId, input.contactIds);
    await reconcilePreparation(store, input.proposalId, now, ids);
    const scale = (await store.scales(input.proposalId)).find((item) => item.activeKey === scaleActiveKey(input.proposalId, input.serviceId, input.dateEventId));
    if (!scale) throw new HttpBadRequestError("Não há data operacional para este serviço.");
    if (input.version !== undefined && scale.version !== input.version) throw scaleConflict([scale]);
    const unchanged = sameSet(scale.contactIds, input.contactIds);
    const after = {
        ...scale,
        confirmedAt: unchanged ? scale.confirmedAt : null,
        confirmedByUserId: unchanged ? scale.confirmedByUserId : null,
        contactIds: input.contactIds,
        version: scale.version + 1,
    };
    if (!await store.updateScales([{ before: scale, after }])) {
        throw await currentScaleConflict(store, input.proposalId, [scale]);
    }
    return preparationView(store, input.proposalId);
}

export async function confirmPreparationDates(
    store: PreparationStore,
    input: { proposalId: string; serviceId: string; dateEventIds: string[]; contactIds: string[]; versions: Record<string, number>; userId: string; saveSelection?: boolean },
    now: Date,
    ids: () => string,
) {
    const proposal = await proposalOf(store, input.proposalId);
    if (!proposal.approved) throw new HttpBadRequestError("Orçamento não aprovado não grava escala.");
    if (!input.contactIds.length) throw new HttpBadRequestError("Confirme com ao menos uma pessoa.");
    if (!input.dateEventIds.length) throw new HttpBadRequestError("Escolha ao menos uma data.");
    await assignable(store, proposal.venueId, input.contactIds);
    await reconcilePreparation(store, input.proposalId, now, ids);
    const open = await store.scales(input.proposalId);
    const scales = [...new Set(input.dateEventIds)].map((dateEventId) => {
        const scale = open.find((item) => item.activeKey === scaleActiveKey(input.proposalId, input.serviceId, dateEventId));
        if (!scale) throw new HttpBadRequestError("Não há data operacional para este serviço.");
        return scale;
    });
    const stale = scales.some((scale) => scale.version !== input.versions[scale.dateEventId]
        || (!input.saveSelection && !sameSet(scale.contactIds, input.contactIds)));
    if (stale) {
        console.error("[event-service-preparation] confirmacao obsoleta", {
            proposalId: input.proposalId,
            serviceId: input.serviceId,
            dateEventIds: input.dateEventIds,
        });
        throw scaleConflict(scales);
    }
    const needsConfirmation = scales.some((scale) => !scale.confirmedAt || !sameSet(scale.contactIds, input.contactIds));
    if (needsConfirmation) {
        const changes = (input.saveSelection ? scales : scales.filter((scale) => !scale.confirmedAt)).map((scale) => {
            const unchanged = sameSet(scale.contactIds, input.contactIds);
            const keepConfirmation = unchanged && scale.confirmedAt;
            return {
                before: scale,
                after: {
                    ...scale,
                    version: scale.version + (input.saveSelection ? 1 : 0),
                    contactIds: unchanged ? scale.contactIds : input.contactIds,
                    confirmedAt: keepConfirmation ? scale.confirmedAt : now,
                    confirmedByUserId: keepConfirmation ? scale.confirmedByUserId : input.userId,
                },
            };
        });
        if (!await store.updateScales(changes)) {
            throw await currentScaleConflict(store, input.proposalId, scales);
        }
    }
    return preparationView(store, input.proposalId);
}

function scaleConflict(scales: StoredScale[]) {
    return new PreparationConflictError(scales.map(({ dateEventId, contactIds, version }) => ({ dateEventId, contactIds, version })));
}

async function currentScaleConflict(store: PreparationStore, proposalId: string, previous: StoredScale[]) {
    const keys = new Set(previous.map((scale) => scale.activeKey));
    return scaleConflict((await store.scales(proposalId)).filter((scale) => scale.activeKey && keys.has(scale.activeKey)));
}

export async function readPreparation(store: PreparationStore, proposalId: string, now: Date, ids: () => string) {
    return guarded(store, proposalId, async () => {
        await reconcilePreparation(store, proposalId, now, ids);
        return preparationView(store, proposalId);
    });
}

export async function authorizePreparation(
    authorizer: Pick<ProposalQuoteAuthorizer, "assert">,
    store: PreparationStore,
    userId: string | undefined,
    proposalId: string,
    write: boolean,
) {
    const proposal = await proposalOf(store, proposalId);
    await authorizer.assert(
        userId,
        proposal.venueId,
        write ? WRITE_DENIAL : READ_DENIAL,
        write ? ["EDIT_VENUE_PROPOSALS"] : ["VIEW_PROPOSAL_INFO", "EDIT_VENUE_PROPOSALS"],
    );
    return proposal;
}

function toLine(line: PreparationLineRow): PreparationLine {
    return { serviceId: line.serviceId, serviceName: line.serviceName, catalogName: line.catalogName };
}
