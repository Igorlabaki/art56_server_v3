import { Request, RequestHandler, Response, Router } from "express";
import { handleErrors } from "../errors/error-handler";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { partnerOriginAccess } from "../middleware/partnerAccess";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { ReadProposalReferralUseCase } from "../use-cases/proposal/read-proposal-referral/use-case-read-proposal-referral";
import { PrismaProposalRepository } from "../repositories/in-prisma/proposal-in-prisma-repository";
import prismaClient from "../services/prisma-client";

type ReferralDeps = {
    authenticate?: RequestHandler;
    access?: typeof partnerOriginAccess;
    read?: ReadProposalReferralUseCase["execute"];
};

function privateHeaders(res: Response) {
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Robots-Tag", "noindex");
}

export function createProposalReferralRouter(deps: ReferralDeps = {}): Router {
    const router = Router({ mergeParams: true });
    const authenticate = deps.authenticate ?? ensureAuthenticate;
    const access = deps.access ?? partnerOriginAccess;
    const read = deps.read ?? ((input) => referralUseCase.execute(input));

    router.use(authenticate);
    router.get("/:proposalId/referral", async (req: Request, res: Response) => {
        privateHeaders(res);
        try {
            const venueId = req.params.venueId;
            const proposalId = req.params.proposalId;
            if (!venueId || !proposalId) {
                res.status(404).json({ title: "Resource Not Found", message: "Orcamento nao encontrado" });
                return;
            }
            const userId = (req as AuthenticatedRequest).user?.id;
            const rights = await access(userId, venueId);
            const body = await read({
                venueId,
                proposalId,
                includeOrigin: rights.includeOrigin,
                includeRate: rights.includeRate,
            });
            res.status(200).json(body);
        } catch (error) {
            const errorResponse = handleErrors(error);
            res.status(errorResponse.statusCode).json(errorResponse.body);
        }
    });

    return router;
}

const referralUseCase = new ReadProposalReferralUseCase(new PrismaProposalRepository(prismaClient));

export const proposalReferralRoutes = createProposalReferralRouter({
    read: (input) => referralUseCase.execute(input),
});
