import { z } from "zod";
import { accessActor, accessHandler, accessIdentifier } from "../../router/venue-access";
import prisma from "../../services/prisma-client";
import { insufficientVenuePermission, venueAccessNotFound, venueMembership, venuePermissions } from "../venue-access/policy";
import { readEventPendencies, readEventPendencySettings, serializeEventPendencySettings } from "./read";

const settingsInput = z.object({
    leadDays: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    warnGuests: z.boolean(), warnWorkers: z.boolean(), warnSchedule: z.boolean(),
    warnContract: z.boolean().optional(), warnPayment: z.boolean().optional(),
}).strict();
const monthInput = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/);

export const getEventPendencySettings = accessHandler(async (req, res) => {
    res.json({ data: await readEventPendencySettings(prisma, accessIdentifier.parse(req.params.venueId)) });
});

export const putEventPendencySettings = accessHandler(async (req, res) => {
    const { leadDays, ...prefs } = settingsInput.parse(req.body);
    const venueId = accessIdentifier.parse(req.params.venueId);
    const data = { ...prefs, leadDays: BigInt(leadDays) };
    const saved = await prisma.venueEventPendenciesSettings.upsert({ where: { venueId }, create: { venueId, ...data }, update: data });
    res.json({ data: serializeEventPendencySettings(saved) });
});

export const getVenueEventPendencies = accessHandler(async (req, res) => {
    const venueId = accessIdentifier.parse(req.params.venueId);
    const month = monthInput.parse(req.query.month);
    const rights = venuePermissions((await venueMembership(prisma, venueId, accessActor(req))).permissions);
    if (!rights.has("VIEW_VENUE_CALENDAR")) throw insufficientVenuePermission();
    res.set("Cache-Control", "no-store");
    res.json({ data: await readEventPendencies(prisma, venueId, rights, { month }) });
});

export const getProposalEventPendencies = accessHandler(async (req, res) => {
    const proposalId = accessIdentifier.parse(req.params.proposalId);
    const dateEventId = accessIdentifier.optional().parse(req.query.dateEventId);
    const proposal = await prisma.proposal.findUnique({ where: { id: proposalId }, select: { venueId: true } });
    if (!proposal) throw venueAccessNotFound();
    const rights = venuePermissions((await venueMembership(prisma, proposal.venueId, accessActor(req))).permissions);
    if (!rights.has("VIEW_PROPOSAL_INFO")) throw insufficientVenuePermission();
    if (dateEventId && !await prisma.dateEvent.findFirst({ where: { id: dateEventId, proposalId, venueId: proposal.venueId }, select: { id: true } })) {
        throw venueAccessNotFound();
    }
    res.set("Cache-Control", "no-store");
    res.json({ data: await readEventPendencies(prisma, proposal.venueId, rights, { proposalId, dateEventId }) });
});
