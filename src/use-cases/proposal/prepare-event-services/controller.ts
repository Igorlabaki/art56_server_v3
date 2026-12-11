import { z } from "zod";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ProposalQuoteAuthorizer, type PermissionDenial } from "../proposal-quote-authorizer";
import { PreparationConflictError } from "./errors";
import {
    confirmTeam,
    presentPreparation,
    saveTeam,
    type PreparationState,
} from "./state";

const VIEW_DENIAL: PermissionDenial = {
    log: "[service-preparation] leitura negada",
    message: "Você não tem permissão para ver a preparação neste espaço.",
};

const EDIT_DENIAL: PermissionDenial = {
    log: "[service-preparation] escrita negada",
    message: "Você não tem permissão para confirmar a equipe neste espaço.",
};

const contactIds = z.array(z.string().trim().min(1).max(191)).max(50);

export const savePreparationSchema = z.object({ contactIds });

export const confirmPreparationSchema = z.object({
    dateEventIds: z.array(z.string().trim().min(1).max(191)).min(1).max(30),
    contactIds,
    versions: z.record(z.string(), z.number().int().nonnegative()),
});

export interface PreparationGateway {
    load(proposalId: string): Promise<PreparationState>;
    save(state: PreparationState): Promise<void>;
}

export class PreparationController {
    constructor(
        private authorizer: Pick<ProposalQuoteAuthorizer, "assert">,
        private gateway: PreparationGateway,
    ) {}

    async read(userId: string | undefined, proposalId: string) {
        const loaded = await this.gateway.load(proposalId);
        await this.authorize(userId, loaded, ["VIEW_PROPOSAL_INFO", "EDIT_VENUE_PROPOSALS"], VIEW_DENIAL);
        const presented = presentPreparation(loaded);
        await this.gateway.save(presented.state);
        return presented.view;
    }

    async save(userId: string | undefined, proposalId: string, serviceId: string, dateEventId: string, body: unknown) {
        const input = savePreparationSchema.parse(body);
        const loaded = await this.gateway.load(proposalId);
        await this.authorize(userId, loaded, ["EDIT_VENUE_PROPOSALS"], EDIT_DENIAL);
        const next = saveTeam(loaded, { serviceId, dateEventId, contactIds: input.contactIds });
        await this.gateway.save(next);
        return presentPreparation(next).view;
    }

    async confirm(userId: string | undefined, proposalId: string, serviceId: string, body: unknown) {
        const input = confirmPreparationSchema.parse(body);
        const loaded = await this.gateway.load(proposalId);
        await this.authorize(userId, loaded, ["EDIT_VENUE_PROPOSALS"], EDIT_DENIAL);
        try {
            const next = confirmTeam(loaded, {
                serviceId,
                dateEventIds: input.dateEventIds,
                contactIds: input.contactIds,
                versions: input.versions,
                userId: userId ?? "",
            });
            await this.gateway.save(next);
            return presentPreparation(next).view;
        } catch (error) {
            if (error instanceof PreparationConflictError) {
                console.error("[service-preparation] conflito", {
                    proposalId,
                    serviceId,
                    dateEventIds: error.current.map((date) => date.dateEventId),
                });
            }
            throw error;
        }
    }

    private async authorize(userId: string | undefined, state: PreparationState, permissions: string[], denial: PermissionDenial) {
        if (!state.proposal) throw new HttpResourceNotFoundError("Orcamento");
        await this.authorizer.assert(userId, state.proposal.venueId, denial, permissions);
    }
}
