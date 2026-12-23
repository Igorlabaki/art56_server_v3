import { HttpResourceNotFoundError } from "../errors/errors-type/http-resource-not-found-error";
import { ProposalRepositoryInterface } from "../repositories/interface/proposal-repository-interface";
import { proposalPublicLookup } from "./proposal-public-key";

export function logPublicProposalAccessDenied(route: string, reason: "invalid-key" | "not-found" | "mismatch") {
    console.error("public-proposal-access-denied", { route, reason });
}

export function readPublicProposalKey(value: string | undefined | null): string | null {
    const key = value?.trim() ?? "";
    if (!key || !proposalPublicLookup(key)) return null;
    return key;
}

export async function resolveProposalForAccess(
    proposalRepository: ProposalRepositoryInterface,
    proposalKey: string | undefined | null,
    route: string,
) {
    const key = readPublicProposalKey(proposalKey);
    if (!key) {
        logPublicProposalAccessDenied(route, "invalid-key");
        throw new HttpResourceNotFoundError("Orcamento");
    }
    const proposal = await proposalRepository.getById(key);
    if (!proposal) {
        logPublicProposalAccessDenied(route, "not-found");
        throw new HttpResourceNotFoundError("Orcamento");
    }
    return proposal;
}

export function assertChildBelongsToProposal(childProposalId: string, proposalId: string, route: string) {
    if (childProposalId !== proposalId) {
        logPublicProposalAccessDenied(route, "mismatch");
        throw new HttpResourceNotFoundError("Orcamento");
    }
}
