import prismaClient from "../../../services/prisma-client";
import type { PreparationGateway } from "./controller";
import { PreparationConflictError } from "./errors";
import type { PreparationState, ScaleRecord } from "./state";

type Db = typeof prismaClient;

export function prismaPreparationGateway(db: Db = prismaClient): PreparationGateway {
    return {
        async load(proposalId) {
            const proposal = await db.proposal.findUnique({
                where: { id: proposalId },
                select: {
                    id: true,
                    venueId: true,
                    approved: true,
                    updatedAt: true,
                    dateEvents: { select: { id: true, type: true, startDate: true, endDate: true } },
                    proposalServices: {
                        select: { id: true, serviceId: true, serviceName: true, service: { select: { name: true } } },
                    },
                },
            });
            if (!proposal) {
                return { proposal: null, dates: [], lines: [], contacts: [], scales: [], indications: [], tasks: [] };
            }
            const [contacts, scales] = await Promise.all([
                db.contact.findMany({
                    where: { venueId: proposal.venueId },
                    select: { id: true, venueId: true, type: true, name: true },
                }),
                db.eventServiceScale.findMany({
                    where: { proposalId },
                    include: { contacts: { orderBy: { position: "asc" } } },
                }),
            ]);
            const state: PreparationState = {
                proposal: {
                    id: proposal.id,
                    venueId: proposal.venueId,
                    approved: proposal.approved,
                    updatedAt: proposal.updatedAt.toISOString(),
                },
                dates: proposal.dateEvents.map((date) => ({
                    id: date.id,
                    type: date.type,
                    startDate: date.startDate,
                    endDate: date.endDate,
                })),
                lines: proposal.proposalServices.map((line) => ({
                    lineId: line.id,
                    serviceId: line.serviceId,
                    serviceName: line.serviceName,
                    catalogName: line.service.name,
                })),
                contacts,
                scales: scales.map((scale) => ({
                    id: scale.id,
                    venueId: scale.venueId,
                    proposalId: scale.proposalId,
                    serviceId: scale.serviceId,
                    dateEventId: scale.dateEventId,
                    cycle: scale.cycle,
                    version: scale.version,
                    baseVersion: scale.version,
                    activeKey: scale.activeKey,
                    confirmedAt: scale.confirmedAt?.toISOString() ?? null,
                    confirmedByUserId: scale.confirmedByUserId,
                    endedAt: scale.endedAt?.toISOString() ?? null,
                    contacts: scale.contacts.map((contact) => ({ contactId: contact.contactId, position: contact.position })),
                })),
                indications: [],
                tasks: [],
            };
            return state;
        },
        async save(state) {
            if (!state.proposal) return;
            const proposalId = state.proposal.id;
            await db.$transaction(async (tx) => {
                for (const scale of state.scales) {
                    await writeScale(tx, scale);
                }
                const kept = new Set(state.scales.map((scale) => scale.id));
                const existing = await tx.eventServiceScale.findMany({ where: { proposalId }, select: { id: true } });
                const stale = existing.filter((scale) => !kept.has(scale.id)).map((scale) => scale.id);
                if (stale.length > 0) {
                    await tx.eventServiceScaleContact.deleteMany({ where: { scaleId: { in: stale } } });
                    await tx.eventServiceScale.deleteMany({ where: { id: { in: stale } } });
                }
            });
        },
    };
}

async function writeScale(tx: Parameters<Parameters<Db["$transaction"]>[0]>[0], scale: ScaleRecord) {
    const current = await tx.eventServiceScale.findUnique({
        where: { id: scale.id },
        select: { version: true, contacts: { orderBy: { position: "asc" }, select: { contactId: true } } },
    });
    if (current && current.version !== scale.baseVersion) {
        throw new PreparationConflictError([{
            dateEventId: scale.dateEventId,
            contactIds: current.contacts.map((contact) => contact.contactId),
            version: current.version,
        }]);
    }
    const data = {
        venueId: scale.venueId,
        proposalId: scale.proposalId,
        serviceId: scale.serviceId,
        dateEventId: scale.dateEventId,
        cycle: scale.cycle,
        version: scale.version,
        activeKey: scale.activeKey,
        confirmedAt: scale.confirmedAt ? new Date(scale.confirmedAt) : null,
        confirmedByUserId: scale.confirmedByUserId,
        endedAt: scale.endedAt ? new Date(scale.endedAt) : null,
    };
    if (!current) {
        await tx.eventServiceScale.create({ data: { id: scale.id, ...data } });
    } else {
        const claimed = await tx.eventServiceScale.updateMany({
            where: { id: scale.id, version: scale.baseVersion },
            data,
        });
        if (!claimed.count) {
            throw new PreparationConflictError([{
                dateEventId: scale.dateEventId,
                contactIds: current.contacts.map((contact) => contact.contactId),
                version: current.version,
            }]);
        }
    }
    await tx.eventServiceScaleContact.deleteMany({ where: { scaleId: scale.id } });
    if (scale.contacts.length > 0) {
        await tx.eventServiceScaleContact.createMany({
            data: scale.contacts.map((contact) => ({ scaleId: scale.id, contactId: contact.contactId, position: contact.position })),
        });
    }
}
