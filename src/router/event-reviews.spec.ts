import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ rights: vi.fn(), proposal: vi.fn(), results: vi.fn(), comments: vi.fn(), prepare: vi.fn() }));
vi.mock("../services/prisma-client", () => ({ default: { proposal: { findUnique: scope.proposal } } }));
vi.mock("../use-cases/venue-access/policy", async (original) => ({
    ...await original<typeof import("../use-cases/venue-access/policy")>(), venueMembership: scope.rights,
}));
vi.mock("../use-cases/event-reviews/results", () => ({ venueReviewResults: scope.results, reviewComments: scope.comments }));
vi.mock("../use-cases/event-reviews/workflow", () => ({ prepareReviewInvite: scope.prepare }));

import { eventReviewRoutes } from "./event-reviews";
import { venueAccessDenied } from "../use-cases/venue-access/policy";

async function call(method: "get" | "post", path: string, params: Record<string, string>, body?: unknown) {
    const router = eventReviewRoutes as unknown as { stack: { route: { path: string; stack: { method: string; handle: (request: Request, response: Response) => Promise<void> }[] } }[] };
    const handler = router.stack.find((layer) => layer.route.path === path)?.route.stack.filter((layer) => layer.method === method).pop()?.handle;
    if (!handler) throw new Error(`Missing test route ${path}`);
    const reply = { status: vi.fn().mockReturnThis(), set: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    await handler({ params, body, query: {}, user: { id: "operator" } } as unknown as Request, reply as unknown as Response);
    return reply;
}

describe("controle de acesso das avaliações", () => {
    beforeEach(() => { vi.resetAllMocks(); scope.proposal.mockResolvedValue({ venueId: "space" }); });

    it("exige permissão de envio e do orçamento em conjunto", async () => {
        const path = "/proposal/:proposalId/review/invite";
        const input = { recipientRevision: "a".repeat(64), periodRevision: "b".repeat(64), confirmedOccurrence: true };
        for (const permissions of ["VIEW_PROPOSAL_INFO", "SEND_PROPOSAL_TEXT"]) {
            scope.rights.mockResolvedValue({ permissions });
            const reply = await call("post", path, { proposalId: "booking" }, input);
            expect(reply.status).toHaveBeenCalledWith(403);
        }
        expect(scope.prepare).not.toHaveBeenCalled();
        scope.rights.mockResolvedValue({ permissions: "VIEW_PROPOSAL_INFO,SEND_PROPOSAL_TEXT" });
        scope.prepare.mockResolvedValue({ created: true, inviteId: "invite" });
        const reply = await call("post", path, { proposalId: "booking" }, input);
        expect(reply.status).toHaveBeenCalledWith(201);
        expect(scope.prepare).toHaveBeenCalledWith("booking", "space", "operator", input);
    });

    it("mantém comentários privados e escopa as consultas ao espaço da rota", async () => {
        scope.rights.mockResolvedValue({ permissions: "VIEW_VENUE_EVENTS" });
        scope.results.mockResolvedValue({ validSubmissionCount: 1, questions: [] });
        const aggregate = await call("get", "/venue/:venueId/review-results", { venueId: "space" });
        expect(aggregate.json).toHaveBeenCalledWith({ validSubmissionCount: 1, questions: [], canReadComments: false });
        const path = "/venue/:venueId/review-results/questions/:questionId/comments";
        const denied = await call("get", path, { venueId: "space", questionId: "improvements-1" });
        expect(denied.status).toHaveBeenCalledWith(403);
        scope.rights.mockRejectedValue(venueAccessDenied("outside"));
        const outside = await call("get", path, { venueId: "outside", questionId: "improvements-1" });
        expect(outside.status).toHaveBeenCalledWith(404);
        expect(outside.json).toHaveBeenCalledWith(expect.not.objectContaining({ venueId: "outside" }));
        expect(scope.comments).not.toHaveBeenCalled();
    });
});
