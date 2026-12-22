import { randomUUID } from "crypto";
import { z } from "zod";
import { Prisma, PrismaClient } from "@prisma/client";
import { handleErrors } from "../../../errors/error-handler";
import { PrismaUserVenuePermissionRepository } from "../../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { PrismaVenueRepository } from "../../../repositories/in-prisma/venue-in-prisma-repository";
import prismaClient from "../../../services/prisma-client";
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import { ProposalQuoteAuthorizer } from "../proposal-quote-authorizer";
import {
    PreparationConflictError,
    PreparationStore,
    StoredScale,
    authorizePreparation,
    confirmPreparationDates,
    readPreparation,
    savePreparationDate,
} from "./prepare-event-services";

const saveBody = z.object({ contactIds: z.array(z.string().min(1)), version: z.number().int().nonnegative().optional() });
const confirmBody = z.object({
    dateEventIds: z.array(z.string().min(1)).min(1),
    contactIds: z.array(z.string().min(1)),
    versions: z.record(z.coerce.number().int().nonnegative()),
    saveSelection: z.boolean().optional(),
});

class ScaleChangedDuringWrite extends Error {}

export function prismaPreparationStore(prisma: PrismaClient): PreparationStore {
    return {
        async getProposal(proposalId) {
            const proposal = await prisma.proposal.findUnique({
                where: { id: proposalId },
                select: { id: true, venueId: true, approved: true, updatedAt: true },
            });
            return proposal;
        },
        async lines(proposalId) {
            const rows = await prisma.proposalService.findMany({
                where: { proposalId },
                orderBy: { joinedAt: "asc" },
                select: { serviceId: true, serviceName: true, service: { select: { name: true } } },
            });
            return rows.map((row) => ({
                serviceId: row.serviceId,
                serviceName: row.serviceName,
                catalogName: row.service.name,
            }));
        },
        async dates(proposalId) {
            return prisma.dateEvent.findMany({
                where: { proposalId },
                select: { id: true, type: true, startDate: true, endDate: true },
            });
        },
        async scales(proposalId) {
            const rows = await prisma.eventServiceScale.findMany({
                where: { proposalId },
                include: { contacts: { orderBy: { position: "asc" } } },
            });
            return rows.map((row) => ({
                id: row.id,
                venueId: row.venueId,
                proposalId: row.proposalId,
                serviceId: row.serviceId,
                dateEventId: row.dateEventId,
                cycle: row.cycle,
                version: row.version,
                activeKey: row.activeKey,
                confirmedAt: row.confirmedAt,
                confirmedByUserId: row.confirmedByUserId,
                endedAt: row.endedAt,
                contactIds: row.contacts.map((contact) => contact.contactId),
            }));
        },
        async saveScale(scale: StoredScale) {
            const { contactIds, ...data } = scale;
            try {
                await prisma.eventServiceScale.create({
                    data: {
                        ...data,
                        contacts: { create: contactIds.map((contactId, position) => ({ contactId, position })) },
                    },
                });
            } catch (error) {
                if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002" || !scale.activeKey
                    || !await prisma.eventServiceScale.findUnique({ where: { activeKey: scale.activeKey }, select: { id: true } })) {
                    throw error;
                }
            }
        },
        async updateScales(changes) {
            try {
                await prisma.$transaction(async (tx) => {
                    const ordered = [...changes].sort((a, b) => a.before.id.localeCompare(b.before.id));
                    for (const { before, after } of ordered) {
                        const updated = await tx.eventServiceScale.updateMany({
                            where: { id: before.id, activeKey: before.activeKey, version: before.version, confirmedAt: before.confirmedAt },
                            data: {
                                version: after.version,
                                activeKey: after.activeKey,
                                confirmedAt: after.confirmedAt,
                                confirmedByUserId: after.confirmedByUserId,
                                endedAt: after.endedAt,
                            },
                        });
                        if (updated.count !== 1) throw new ScaleChangedDuringWrite();
                        if (before.contactIds.length === after.contactIds.length
                            && before.contactIds.every((id, index) => id === after.contactIds[index])) continue;
                        await tx.eventServiceScaleContact.deleteMany({ where: { scaleId: before.id } });
                        if (after.contactIds.length) {
                            await tx.eventServiceScaleContact.createMany({
                                data: after.contactIds.map((contactId, position) => ({ scaleId: before.id, contactId, position })),
                            });
                        }
                    }
                });
                return true;
            } catch (error) {
                if (error instanceof ScaleChangedDuringWrite
                    || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034")) return false;
                throw error;
            }
        },
        async contacts(venueId, ids) {
            if (!ids.length) return [];
            const rows = await prisma.contact.findMany({
                where: { venueId, id: { in: ids } },
                select: { id: true, name: true, type: true, venueId: true },
            });
            return rows;
        },
    };
}

export function defaultPreparation() {
    const prisma = prismaClient;
    return {
        store: prismaPreparationStore(prisma),
        authorizer: new ProposalQuoteAuthorizer(new PrismaVenueRepository(prisma), new PrismaUserVenuePermissionRepository(prisma)),
        now: () => new Date(),
        ids: () => randomUUID(),
    };
}

type PreparationRuntime = ReturnType<typeof defaultPreparation>;

function send(res: { status: (code: number) => { json: (body: unknown) => void } }, error: unknown) {
    if (error instanceof PreparationConflictError) {
        res.status(409).json({ message: error.message, current: error.current });
        return;
    }
    const handled = handleErrors(error);
    res.status(handled.statusCode).json(handled.body);
}

export async function getPreparationContacts(req: AuthenticatedRequest, res: { status: (code: number) => { json: (body: unknown) => void } }, runtime: PreparationRuntime = defaultPreparation(), db = prismaClient) {
    try {
        const proposal = await authorizePreparation(runtime.authorizer, runtime.store, req.user?.id, req.params.proposalId, false);
        await runtime.authorizer.assert(req.user?.id, proposal.venueId, {
            log: "[preparation-contacts] acesso negado", message: "Você não tem acesso às opções de escala desta casa.",
        }, ["EDIT_VENUE_PROPOSALS", "VIEW_VENUE_CONTACTS", "EDIT_VENUE_CONTACTS"]);
        const data = await db.contact.findMany({
            where: { venueId: proposal.venueId, type: { in: ["TEAM_MEMBER", "SUPPLIER"] } },
            select: { id: true, name: true, type: true },
            orderBy: [{ name: "asc" }, { id: "asc" }],
        });
        res.status(200).json({ data });
    } catch (error) {
        send(res, error);
    }
}

export async function getServicePreparation(req: AuthenticatedRequest, res: { status: (code: number) => { json: (body: unknown) => void } }, runtime: PreparationRuntime = defaultPreparation()) {
    try {
        await authorizePreparation(runtime.authorizer, runtime.store, req.user?.id, req.params.proposalId, false);
        const data = await readPreparation(runtime.store, req.params.proposalId, runtime.now(), runtime.ids);
        res.status(200).json({ data });
    } catch (error) {
        send(res, error);
    }
}

export async function putServicePreparation(req: AuthenticatedRequest, res: { status: (code: number) => { json: (body: unknown) => void } }, runtime: PreparationRuntime = defaultPreparation()) {
    try {
        const body = saveBody.parse(req.body);
        await authorizePreparation(runtime.authorizer, runtime.store, req.user?.id, req.params.proposalId, true);
        const data = await savePreparationDate(runtime.store, {
            proposalId: req.params.proposalId,
            serviceId: req.params.serviceId,
            dateEventId: req.params.dateEventId,
            contactIds: body.contactIds,
            version: body.version,
        }, runtime.now(), runtime.ids);
        res.status(200).json({ data });
    } catch (error) {
        send(res, error);
    }
}

export async function postServicePreparationConfirm(req: AuthenticatedRequest, res: { status: (code: number) => { json: (body: unknown) => void } }, runtime: PreparationRuntime = defaultPreparation()) {
    try {
        const body = confirmBody.parse(req.body);
        await authorizePreparation(runtime.authorizer, runtime.store, req.user?.id, req.params.proposalId, true);
        const data = await confirmPreparationDates(runtime.store, {
            proposalId: req.params.proposalId,
            serviceId: req.params.serviceId,
            dateEventIds: body.dateEventIds,
            contactIds: body.contactIds,
            versions: body.versions,
            saveSelection: body.saveSelection,
            userId: req.user.id,
        }, runtime.now(), runtime.ids);
        res.status(200).json({ data });
    } catch (error) {
        send(res, error);
    }
}
