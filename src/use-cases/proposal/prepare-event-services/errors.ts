export type PreparationConflictDate = {
    dateEventId: string;
    contactIds: string[];
    version: number;
};

export class PreparationConflictError extends Error {
    statusCode = 409;
    name = "Conflito";
    current: PreparationConflictDate[];

    constructor(current: PreparationConflictDate[]) {
        super("A equipe desta data já mudou.");
        this.current = current;
    }
}

export class PreparationDisabledError extends Error {
    statusCode = 409;
    name = "Conflito";
    message = "A preparação só existe quando o orçamento vira evento.";

    constructor() {
        super("A preparação só existe quando o orçamento vira evento.");
    }
}
