import { createHash, randomBytes, timingSafeEqual } from "crypto";

export const PARTNER_LINK_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const PARTNER_SESSION_TTL_MS = 15 * 60 * 1000;

export function partnerSecret(): string {
    return randomBytes(32).toString("base64url");
}

export function partnerPublicCode(): string {
    return randomBytes(16).toString("base64url");
}

export function partnerTokenDigest(raw: string): Buffer {
    return createHash("sha256").update(raw, "utf8").digest();
}

export function partnerDigestEquals(left: Buffer | null | undefined, right: Buffer): boolean {
    if (!left || left.length !== right.length) return false;
    return timingSafeEqual(left, right);
}

export type PartnerAccessFailure = "NOT_FOUND" | "UNPROCESSABLE" | "CONFLICT";

export class PartnerAccessError extends Error {
    readonly status: number;

    constructor(
        readonly failure: PartnerAccessFailure,
        readonly errorCode: string,
        readonly title: string,
        message: string,
    ) {
        super(message);
        this.name = title;
        this.status = failure === "NOT_FOUND" ? 404 : failure === "UNPROCESSABLE" ? 422 : 409;
    }
}

export function assertSellerActivationEmail(activating: boolean, email: string | null): void {
    if (activating && !email) {
        throw new PartnerAccessError("UNPROCESSABLE", "EMAIL_REQUIRED", "Vendedor", "Informe o e-mail para ativar o vendedor.");
    }
}

export function assertPartnerRate(enabled: boolean, rateBps: number | null): void {
    if (enabled && rateBps === null) {
        throw new PartnerAccessError("UNPROCESSABLE", "RATE_REQUIRED", "Taxa invalida", "Ativar exige taxa definida.");
    }
    if (rateBps === null) return;
    if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000) {
        throw new PartnerAccessError("UNPROCESSABLE", "RATE_RANGE", "Taxa invalida", "A taxa fica entre 0% e 100%.");
    }
}
