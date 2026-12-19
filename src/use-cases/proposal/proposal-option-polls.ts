import { createHash, randomBytes } from "node:crypto";
import { Prisma, type ProposalOptionPoll } from "@prisma/client";
import { z } from "zod";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import prisma from "../../services/prisma-client";
import { publishedProposal, readPublicProposalOptions } from "./proposal-options";
import { proposalAuditRequested, writeProposalAudit } from "../venue-audit/proposal-audit";

const management = z.object({
    revision: z.number().int().positive(),
});
export const managePoll = z.discriminatedUnion("action", [
    management.extend({ action: z.literal("status") }),
    management.extend({ action: z.literal("close"), pollId: z.string().length(24) }),
    management.extend({ action: z.literal("reopen"), pollId: z.string().length(24) }),
    management.extend({
        action: z.literal("create"),
        question: z.string().trim().min(1).max(160),
        optionIds: z.array(z.string().uuid()).min(2).max(100),
        showPrices: z.boolean(),
        deadline: z.string().datetime().optional(),
    }),
]);
export const votePoll = z.object({ voter: z.string().uuid(), optionId: z.string().uuid() });
export const readPoll = z.object({ voter: z.string().uuid().optional() });

type PublishedOption = NonNullable<Awaited<ReturnType<typeof readPublicProposalOptions>>>["options"][number];
type PollOption = Pick<PublishedOption, "id" | "name" | "startDate" | "endDate" | "guestNumber" | "extraHourCourtesyQuantity"> & {
    totalAmount?: number;
    services: Pick<PublishedOption["services"][number], "name" | "courtesyQuantity">[];
};

export function projectPollOption(option: PublishedOption, showPrices: boolean): PollOption {
    return {
        id: option.id, name: option.name, startDate: option.startDate, endDate: option.endDate,
        guestNumber: option.guestNumber, extraHourCourtesyQuantity: option.extraHourCourtesyQuantity,
        services: option.services.map(({ name, courtesyQuantity }) => ({ name, courtesyQuantity })),
        ...(showPrices ? { totalAmount: option.totalAmount } : {}),
    };
}

const voterDigest = (pollId: string, voter: string) => createHash("sha256").update(`${pollId}:${voter}`).digest("hex");

async function voteCounts(pollId: string): Promise<Record<string, number>> {
    const rows = await prisma.proposalOptionPollVote.groupBy({ by: ["optionId"], where: { pollId }, _count: { _all: true } });
    return Object.fromEntries(rows.map((row) => [row.optionId, row._count._all]));
}

async function lockPublication(tx: Prisma.TransactionClient, proposalId: string, revision: number) {
    const [publication] = await tx.$queryRaw<Array<{ publishedRevision: number; selectedOptionId: string | null }>>`
        SELECT publishedRevision, selectedOptionId FROM proposal_option_set
        WHERE proposalId = ${proposalId} FOR UPDATE
    `;
    return publication?.publishedRevision === revision && !publication.selectedOptionId;
}

function publicPoll(poll: ProposalOptionPoll, publication: { publishedRevision: number; selectedOptionId: string | null } | null) {
    const closed = !publication || Boolean(publication.selectedOptionId)
        || publication.publishedRevision !== poll.revision || !!poll.closedAt
        || (poll.deadline !== null && poll.deadline <= new Date());
    const options = poll.options as unknown as PollOption[];
    return {
        id: poll.id, question: poll.question, showPrices: poll.showPrices, deadline: poll.deadline, closed,
        options: poll.showPrices ? options : options.map(({ totalAmount, ...option }) => option),
    };
}

export async function managePublicOptionPoll(reference: string, input: z.infer<typeof managePoll>) {
    const proposal = await publishedProposal(reference);
    const publication = proposal.optionSet;
    if (!publication?.published || publication.publishedRevision !== input.revision) {
        throw new HttpConflictError("Atualize a página para conferir a publicação atual.");
    }

    let poll = await prisma.proposalOptionPoll.findFirst({
        where: { proposalId: proposal.id }, orderBy: { createdAt: "desc" },
    });

    if (input.action === "create") {
        if (publication.selectedOptionId) throw new HttpConflictError("A proposta já tem uma opção escolhida.");
        const deadline = input.deadline ? new Date(input.deadline) : null;
        if (deadline && deadline <= new Date()) throw new HttpBadRequestError("Informe um prazo futuro.");
        const ids = new Set(input.optionIds);
        const data = await readPublicProposalOptions(reference);
        if (data?.revision !== input.revision || data.selectedOptionId) throw new HttpConflictError("A publicação mudou.");
        const choices = data.options.filter((option) => ids.has(option.id));
        if (choices.length < 2 || choices.length !== ids.size) throw new HttpBadRequestError("Selecione opções desta publicação.");
        const options = choices.map((option) => projectPollOption(option, input.showPrices));
        poll = await prisma.$transaction(async (tx) => {
            if (!await lockPublication(tx, proposal.id, input.revision)) {
                throw new HttpConflictError("A publicação mudou.");
            }
            const existing = await tx.proposalOptionPoll.findUnique({ where: { activeKey: proposal.id } });
            if (existing && !publicPoll(existing, publication).closed) throw new HttpConflictError("Já existe uma enquete aberta.");
            if (existing) await tx.proposalOptionPoll.update({
                where: { id: existing.id }, data: { activeKey: null, closedAt: existing.closedAt ?? new Date() },
            });
            const created = await tx.proposalOptionPoll.create({
                data: {
                    id: randomBytes(18).toString("base64url"), proposalId: proposal.id, activeKey: proposal.id,
                    revision: input.revision, question: input.question, showPrices: input.showPrices,
                    deadline, options: options as unknown as Prisma.InputJsonValue,
                },
            });
            await writeProposalAudit(tx, proposal, "POLL_OPENED", [
                { field: "pollStatus", before: null, after: "Aberta" },
                { field: "publishedRevision", before: null, after: input.revision },
            ]);
            return created;
        });
    } else if (input.action === "close") {
        if (!poll || poll.id !== input.pollId) throw new HttpResourceNotFoundError("Enquete");
        const pollId = poll.id;
        poll = await prisma.$transaction(async (tx) => {
            if (!await lockPublication(tx, proposal.id, input.revision)) {
                throw new HttpConflictError("A publicação mudou.");
            }
            const result = await tx.proposalOptionPoll.updateMany({
                where: { id: pollId, revision: input.revision, closedAt: null, activeKey: proposal.id },
                data: { closedAt: new Date(), activeKey: null },
            });
            if (!result.count) throw new HttpConflictError("A enquete mudou. Atualize a página.");
            await writeProposalAudit(tx, proposal, "POLL_CLOSED", [
                { field: "pollStatus", before: "Aberta", after: "Encerrada" },
            ]);
            return tx.proposalOptionPoll.findUnique({ where: { id: pollId } });
        });
    } else if (input.action === "reopen") {
        poll = await prisma.$transaction(async (tx) => {
            if (!await lockPublication(tx, proposal.id, input.revision)) {
                throw new HttpConflictError("Só é possível reabrir uma enquete da publicação atual com a escolha pendente.");
            }
            const latest = await tx.proposalOptionPoll.findFirst({
                where: { proposalId: proposal.id }, orderBy: { createdAt: "desc" },
            });
            if (!latest || latest.id !== input.pollId || latest.revision !== input.revision) {
                throw new HttpConflictError("Esta enquete não é a mais recente da publicação atual.");
            }
            const active = await tx.proposalOptionPoll.findUnique({ where: { activeKey: proposal.id } });
            if (active && active.id !== latest.id) throw new HttpConflictError("Já existe outra enquete ativa.");
            if (!publicPoll(latest, publication).closed) return latest;

            const reopened = await tx.proposalOptionPoll.update({
                where: { id: latest.id },
                data: {
                    closedAt: null,
                    activeKey: proposal.id,
                    deadline: latest.deadline && latest.deadline <= new Date() ? null : latest.deadline,
                },
            });
            await writeProposalAudit(tx, proposal, "POLL_REOPENED", [
                { field: "pollStatus", before: "Encerrada", after: "Aberta" },
            ]);
            return reopened;
        });
    }

    if (!poll) return null;
    const result = publicPoll(poll, publication);
    return {
        ...result,
        canReopen: result.closed && poll.revision === publication.publishedRevision && !publication.selectedOptionId,
        counts: await voteCounts(poll.id),
    };
}

export async function readPublicOptionPoll(id: string, voter?: string) {
    const poll = await prisma.proposalOptionPoll.findUnique({
        where: { id }, include: { proposal: { select: { optionSet: true, venue: {
            select: { name: true, logoUrl: true, proposalPrimaryColor: true, proposalSecondaryColor: true, proposalTextColor: true },
        } } } },
    });
    if (!poll) throw new HttpResourceNotFoundError("Enquete");
    const vote = voter ? await prisma.proposalOptionPollVote.findUnique({
        where: { pollId_voterKey: { pollId: id, voterKey: voterDigest(id, voter) } },
    }) : null;
    const publication = poll.proposal.optionSet;
    const result = publicPoll(poll, publication);
    const confirmedId = publication?.publishedRevision === poll.revision ? publication.selectedOptionId : null;
    let confirmedOptionName = result.options.find((option) => option.id === confirmedId)?.name;
    if (confirmedId && !confirmedOptionName) {
        const current = await readPublicProposalOptions(poll.proposalId);
        if (current?.revision === poll.revision && current.selectedOptionId === confirmedId) {
            confirmedOptionName = current.options.find((option) => option.id === confirmedId)?.name;
        }
    }
    const counts = result.closed ? await voteCounts(poll.id) : null;
    const highestCount = counts ? Math.max(0, ...result.options.map((option) => counts[option.id] ?? 0)) : 0;
    return {
        ...result, venue: poll.proposal.venue, selectedOptionId: vote?.optionId ?? null, confirmedOptionName,
        ...(counts && { result: {
            highestCount,
            leadingOptionIds: highestCount > 0 ? result.options.filter((option) => counts[option.id] === highestCount).map((option) => option.id) : [],
        } }),
    };
}

export async function writePublicPollVote(id: string, vote: z.infer<typeof votePoll>) {
    return prisma.$transaction(async (tx) => {
        const poll = await tx.proposalOptionPoll.findUnique({ where: { id } });
        if (!poll) throw new HttpResourceNotFoundError("Enquete");
        if (!(poll.options as unknown as PollOption[]).some((option) => option.id === vote.optionId)) {
            throw new HttpBadRequestError("Escolha uma opção desta enquete.");
        }
        if (!await lockPublication(tx, poll.proposalId, poll.revision)) throw new HttpConflictError("A enquete foi encerrada.");
        const [open] = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM proposal_option_poll
            WHERE id = ${id} AND activeKey = ${poll.proposalId} AND closedAt IS NULL
                AND (deadline IS NULL OR deadline > UTC_TIMESTAMP(3))
            FOR UPDATE
        `;
        if (!open) throw new HttpConflictError("A enquete foi encerrada.");
        const voterKey = voterDigest(id, vote.voter);
        const previous = proposalAuditRequested() ? await tx.proposalOptionPollVote.findUnique({
            where: { pollId_voterKey: { pollId: id, voterKey } }, select: { optionId: true },
        }) : null;
        await tx.proposalOptionPollVote.upsert({
            where: { pollId_voterKey: { pollId: id, voterKey } },
            create: { pollId: id, voterKey, optionId: vote.optionId },
            update: { optionId: vote.optionId },
        });
        if (proposalAuditRequested() && previous?.optionId !== vote.optionId) {
            const proposal = await tx.proposal.findUniqueOrThrow({
                where: { id: poll.proposalId }, select: { id: true, venueId: true },
            });
            await writeProposalAudit(tx, proposal, "POLL_VOTED", [
                { field: "optionId", before: previous?.optionId ?? null, after: vote.optionId },
                { field: "publishedRevision", before: null, after: poll.revision },
            ]);
        }
        return { selectedOptionId: vote.optionId };
    });
}
