import type { Request } from "express";

export function readProposalKeyFromRequest(req: Request): string | undefined {
    const queryKey = typeof req.query?.proposalId === "string" ? req.query.proposalId : undefined;
    const bodyKey = typeof req.body?.proposalId === "string" ? req.body.proposalId : undefined;
    const paramKey = typeof req.params?.proposalId === "string" ? req.params.proposalId : undefined;
    return queryKey ?? bodyKey ?? paramKey;
}
