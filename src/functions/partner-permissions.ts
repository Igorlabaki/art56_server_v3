export const PARTNER_PERMISSION = {
    manage: "MANAGE_PARTNERS",
    origin: "VIEW_PARTNER_ORIGIN",
    pay: "PAY_PARTNER_COMMISSION",
    ledger: "PAY_PARTNER_COMMISSION",
    correct: "CORRECT_PARTNER_COMMISSION",
} as const;

export type PartnerOperation = keyof typeof PARTNER_PERMISSION;

export const SELLER_PERMISSION = {
    read: "VIEW_VENUE_SELLERS",
    manage: "MANAGE_VENUE_SELLERS",
    origin: "VIEW_SELLER_ORIGIN",
    ledger: "VIEW_SELLER_COMMISSIONS",
    pay: "PAY_SELLER_COMMISSION",
    correct: "CORRECT_SELLER_COMMISSION",
} as const;

export type SellerOperation = keyof typeof SELLER_PERMISSION;

export function sellerOperationAllowed(csv: string, operation: SellerOperation): boolean {
    return permissionSet(csv).has(SELLER_PERMISSION[operation]);
}

/** Papéis aprovados para concessão automática. Vazio de propósito. */
export const AUTOMATIC_PARTNER_GRANTS: readonly string[] = [];

export const PARTNER_DENIED = "Acesso negado.";

export function permissionSet(csv: string): Set<string> {
    return new Set(csv.split(",").map((item) => item.trim()).filter(Boolean));
}

export function grantPartnerPermission(csv: string, permission: string): string {
    const items = [...permissionSet(csv)];
    if (items.includes(permission)) return items.join(",");
    return [...items, permission].join(",");
}

export function applyAutomaticPartnerGrants(csv: string): string {
    return AUTOMATIC_PARTNER_GRANTS.reduce(
        (current, permission) => grantPartnerPermission(current, permission),
        [...permissionSet(csv)].join(","),
    );
}

export function partnerOperationAllowed(csv: string, operation: PartnerOperation): boolean {
    return permissionSet(csv).has(PARTNER_PERMISSION[operation]);
}

const DROPPED_AUDIT_KEYS = new Set([
    "token",
    "secret",
    "password",
    "authorization",
    "cookie",
    "email",
    "whatsapp",
    "cpf",
    "cnpj",
    "phone",
    "body",
    "secrethash",
    "accesstoken",
]);

export function minimizePartnerAudit(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(minimizePartnerAudit);
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (DROPPED_AUDIT_KEYS.has(key.toLowerCase())) continue;
        out[key] = minimizePartnerAudit(item);
    }
    return out;
}
