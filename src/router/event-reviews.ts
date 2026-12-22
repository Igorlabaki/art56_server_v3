import { Request, Response, Router } from "express";
import { ZodError, z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import prisma from "../services/prisma-client";
import { insufficientVenuePermission, VenueAccessError, venueMembership, venuePermissions } from "../use-cases/venue-access/policy";
import { getReviewSettings, saveReviewSettings, reviewNotFound } from "../use-cases/event-reviews/store";
import { digest, inviteInput, ReviewError, settingsInput, submissionInput, tokenInput } from "../use-cases/event-reviews/rules";
import { invalidateReviewSubmission, prepareReviewInvite, proposalReviewSummary, readPublicReview, reviewSubmissionDetail, revokeReviewInvite, submitPublicReview } from "../use-cases/event-reviews/workflow";
import { reviewComments, venueReviewResults } from "../use-cases/event-reviews/results";
import { accessActor, accessIdentifier, replyAccessError } from "./venue-access";

const info = "VIEW_PROPOSAL_INFO";
const personal = "VIEW_PROPOSAL_PERSONAL_INFO";
const send = "SEND_PROPOSAL_TEXT";
const manage = "EDIT_VENUE_INFO";
const venueEvents = "VIEW_VENUE_EVENTS";

function handle(action: (req: Request, res: Response) => Promise<unknown>) {
    return async (req: Request, res: Response): Promise<void> => {
        res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer");
        try { await action(req, res); }
        catch (error) {
            if (error instanceof ReviewError) {
                res.status(error.status).json({ code: error.code, message: error.message, field: error.field });
            } else if (error instanceof ZodError) {
                res.status(422).json({ code: "INVALID_INPUT", message: "Confira os dados e tente novamente.", field: error.issues[0]?.path.join(".") });
            } else {
                replyAccessError(res, error);
            }
        }
    };
}

async function authorize(req: Request, venueId: string, ...required: string[]) {
    const membership = await venueMembership(prisma, venueId, accessActor(req)).catch((error: unknown) => {
        if (error instanceof VenueAccessError && error.status === 403) throw reviewNotFound();
        throw error;
    });
    const rights = venuePermissions(membership.permissions);
    if (!required.every((permission) => rights.has(permission))) throw insufficientVenuePermission();
    return rights;
}

async function budget(req: Request, ...permissions: string[]) {
    const proposalId = accessIdentifier.parse(req.params.proposalId);
    const proposal = await prisma.proposal.findUnique({ where: { id: proposalId }, select: { venueId: true } });
    if (!proposal) throw reviewNotFound();
    return { proposalId, venueId: proposal.venueId, rights: await authorize(req, proposal.venueId, info, ...permissions) };
}

export const eventReviewRoutes = Router();
eventReviewRoutes.get("/venue/:venueId/review-settings", ensureAuthenticate, handle(async (req, res) => {
    const venueId = accessIdentifier.parse(req.params.venueId);
    await authorize(req, venueId, manage);
    res.json(await getReviewSettings(venueId));
}));
eventReviewRoutes.put("/venue/:venueId/review-settings", ensureAuthenticate, handle(async (req, res) => {
    const venueId = accessIdentifier.parse(req.params.venueId);
    await authorize(req, venueId, manage);
    res.json(await saveReviewSettings(venueId, accessActor(req), settingsInput.parse(req.body)));
}));
eventReviewRoutes.get("/venue/:venueId/review-results", ensureAuthenticate, handle(async (req, res) => {
    const venueId = accessIdentifier.parse(req.params.venueId);
    const rights = await authorize(req, venueId, venueEvents);
    res.json({ ...await venueReviewResults(venueId), canReadComments: rights.has(info) && rights.has(personal) });
}));
eventReviewRoutes.get("/venue/:venueId/review-results/questions/:questionId/comments", ensureAuthenticate, handle(async (req, res) => {
    const venueId = accessIdentifier.parse(req.params.venueId);
    await authorize(req, venueId, venueEvents, info, personal);
    res.json(await reviewComments(venueId, accessIdentifier.parse(req.params.questionId), accessIdentifier.optional().parse(req.query.cursor)));
}));
eventReviewRoutes.get("/proposal/:proposalId/review", ensureAuthenticate, handle(async (req, res) => {
    const { proposalId, rights } = await budget(req);
    res.json(await proposalReviewSummary(proposalId, {
        send: rights.has(send), read: rights.has(personal), revoke: rights.has(manage), invalidate: rights.has(manage) && rights.has(personal),
        edit: rights.has("EDIT_VENUE_PROPOSALS") || rights.has(manage), dates: rights.has("VIEW_PROPOSAL_DATES"),
    }));
}));
eventReviewRoutes.post("/proposal/:proposalId/review/invite", ensureAuthenticate, handle(async (req, res) => {
    const { proposalId, venueId } = await budget(req, send);
    const { created, ...result } = await prepareReviewInvite(proposalId, venueId, accessActor(req), inviteInput.parse(req.body));
    res.status(created ? 201 : 200).json(result);
}));
eventReviewRoutes.post("/proposal/:proposalId/review/invites/:inviteId/revoke", ensureAuthenticate, handle(async (req, res) => {
    const { proposalId, venueId } = await budget(req, manage);
    res.json(await revokeReviewInvite(proposalId, venueId, accessIdentifier.parse(req.params.inviteId), accessActor(req)));
}));
eventReviewRoutes.get("/proposal/:proposalId/review/submissions/:submissionId", ensureAuthenticate, handle(async (req, res) => {
    const { proposalId, venueId } = await budget(req, personal);
    res.json(await reviewSubmissionDetail(proposalId, venueId, accessIdentifier.parse(req.params.submissionId)));
}));
eventReviewRoutes.post("/proposal/:proposalId/review/submissions/:submissionId/invalidate", ensureAuthenticate, handle(async (req, res) => {
    const { proposalId, venueId } = await budget(req, personal, manage);
    const { reason } = z.object({ reason: z.string().trim().min(1).max(300) }).strict().parse(req.body);
    res.json(await invalidateReviewSubmission(proposalId, venueId, accessIdentifier.parse(req.params.submissionId), accessActor(req), reason));
}));

const attempts = new Map<string, { count: number; until: number }>();
function throttle(key: string, limit: number) {
    const now = Date.now();
    if (attempts.size >= 5000) {
        for (const [id, entry] of attempts) if (entry.until <= now) attempts.delete(id);
        if (attempts.size >= 5000 && !attempts.has(key)) throw new ReviewError(429, "TOO_MANY_REQUESTS", "Aguarde um momento e tente novamente.");
    }
    const current = attempts.get(key);
    const entry = current && current.until > now ? current : { count: 0, until: now + 60_000 };
    attempts.set(key, entry);
    if (++entry.count > limit) throw new ReviewError(429, "TOO_MANY_REQUESTS", "Aguarde um momento e tente novamente.");
}

function publicToken(req: Request) {
    throttle(`source:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`, 60);
    const token = tokenInput.safeParse(req.body?.token);
    if (!token.success) throw reviewNotFound();
    throttle(`invite:${digest(token.data)}`, 30);
    return token.data;
}

eventReviewRoutes.post("/public/event-reviews/read", handle(async (req, res) => {
    res.json(await readPublicReview(publicToken(req)));
}));
eventReviewRoutes.post("/public/event-reviews/submit", handle(async (req, res) => {
    const state = await readPublicReview(publicToken(req));
    const created = state.status === "received" ? false : await submitPublicReview(submissionInput.parse(req.body));
    res.status(created ? 201 : 200).json({ status: "received" });
}));
