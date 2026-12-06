import { HttpBadRequestError } from "../errors/errors-type/htttp-bad-request-error";

type OptionClosure = {
    optionSet?: { publishedRevision: number; selectedOptionId: string | null } | null;
    venueId: string;
    startDate: Date;
    endDate: Date;
};

export function assertProposalOptionClosure(
    proposal: OptionClosure | null,
    event?: { venueId: string; startDate: Date; endDate: Date },
) {
    if (!proposal?.optionSet?.publishedRevision) return;
    if (!proposal.optionSet.selectedOptionId) {
        throw new HttpBadRequestError("Aguarde a escolha de uma opção antes de fechar o orçamento.");
    }
    if (event && (
        event.venueId !== proposal.venueId ||
        event.startDate.getTime() !== proposal.startDate.getTime() ||
        event.endDate.getTime() !== proposal.endDate.getTime()
    )) {
        throw new HttpBadRequestError("O horário do evento deve corresponder à opção escolhida pelo cliente.");
    }
}
