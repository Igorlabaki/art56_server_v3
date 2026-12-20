import { randomUUID } from "crypto";
import { z } from "zod";
import { PrismaClient } from "@prisma/client";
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

const saveBody = z.object({ contactIds: z.array(z.string().min(1)) });
const confirmBody = z.object({
    dateEventIds: z.array(z.string().min(1)).min(1),
    contactIds: z.array(z.string().min(1)),
    versions: z.record(z.coerce.number().int().nonnegative()),
});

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
            const contacts = scale.contactIds.map((contactId, position) => ({ contactId, position }));
            await prisma.$transaction(async (tx) => {
                await tx.eventServiceScale.upsert({
                    where: { id: scale.id },
                    create: {
                        id: scale.id,
                        venueId: scale.venueId,
                        proposalId: scale.proposalId,
                        serviceId: scale.serviceId,
                        dateEventId: scale.dateEventId,
                        cycle: scale.cycle,
                        version: scale.version,
                        activeKey: scale.activeKey,
                        confirmedAt: scale.confirmedAt,
                        confirmedByUserId: scale.confirmedByUserId,
                        endedAt: scale.endedAt,
                    },
                    update: {
                        version: scale.version,
                        activeKey: scale.activeKey,
                        confirmedAt: scale.confirmedAt,
                        confirmedByUserId: scale.confirmedByUserId,
                        endedAt: scale.endedAt,
                    },
                });
                await tx.eventServiceScaleContact.deleteMany({ where: { scaleId: scale.id } });
                if (contacts.length) {
                    await tx.eventServiceScaleContact.createMany({
                        data: contacts.map((contact) => ({ scaleId: scale.id, ...contact })),
                    });
                }
            });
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
            userId: req.user.id,
        }, runtime.now(), runtime.ids);
        res.status(200).json({ data });
    } catch (error) {
        send(res, error);
    }
}
