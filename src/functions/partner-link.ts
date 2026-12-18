import { createHash } from "crypto";

export class PartnerLinkError extends Error {
    constructor(readonly code: "DUPLICATE" | "CROSS_VENUE" | "WRITES_DISABLED" | "INVALID" | "PII" | "DISABLED" | "HISTORY") {
        super(code);
    }
}

const CLIENT_PII = new Set([
    "email",
    "whatsapp",
    "cpf",
    "cnpj",
    "rg",
    "phone",
    "clientname",
    "completeclientname",
    "document",
]);

export function canonicalPartnerCode(raw: string): string {
    const code = raw.normalize("NFC").trim();
    if (!code || code.length > 64 || /\s/.test(code)) throw new PartnerLinkError("INVALID");
    return code;
}

export function partnerCodeDigest(raw: string): Buffer {
    return createHash("sha256").update(canonicalPartnerCode(raw), "utf8").digest();
}

export const linkTreeCodePattern = /^[A-Za-z0-9_-]{22}$/;

export function assertNoClientPii(value: unknown): void {
    if (Array.isArray(value)) {
        value.forEach(assertNoClientPii);
        return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (CLIENT_PII.has(key.toLowerCase())) throw new PartnerLinkError("PII");
        assertNoClientPii(item);
    }
}
