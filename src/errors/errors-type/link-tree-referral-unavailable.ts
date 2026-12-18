export class LinkTreeReferralUnavailable extends Error {
    constructor() {
        super("Este link de indicação não está mais disponível.");
    }
}
