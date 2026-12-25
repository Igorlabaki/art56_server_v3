import { delegablePermissions, VenueAccessError } from "../venue-access/policy";

const extraVenueKeys = [
    "SEND_PROPOSAL_INFO", "SEND_PROPOSAL_TEXT", "SEND_PROPOSAL_LINKS", "SEND_PROPOSAL_DOCUMENTS",
    "EDIT_PROPOSAL_INFO", "EDIT_PROPOSAL_DATES", "EDIT_PROPOSAL_PAYMENTS", "EDIT_PROPOSAL_DOCUMENTS",
    "EDIT_PROPOSAL_ATTENDANCE_LIST", "CONFIRM_PROPOSAL_ATTENDANCE_LIST",
    "EDIT_VENUE_INFO", "EDIT_VENUE_SITE", "EDIT_VENUE_PRICES", "EDIT_VENUE_EXPENSES", "EDIT_VENUE_PROPOSALS",
    "VIEW_VENUE_PERMISSIONS", "MANAGE_VENUE_ACCESS",
    "USE_MCP", "VIEW_MCP_FINANCE", "VIEW_MCP_RECORDS",
    "MANAGE_PARTNERS", "VIEW_PARTNER_ORIGIN", "PAY_PARTNER_COMMISSION", "CORRECT_PARTNER_COMMISSION",
    "VIEW_VENUE_SELLERS", "MANAGE_VENUE_SELLERS", "VIEW_SELLER_ORIGIN", "VIEW_SELLER_COMMISSIONS",
    "PAY_SELLER_COMMISSION", "CORRECT_SELLER_COMMISSION",
    "VIEW_AMOUNTS",
    "FIN_READ", "FIN_EDIT", "FIN_PAY", "FIN_REVERSE", "FIN_CONFIGURE", "FIN_CANCEL", "FIN_TAX", "FIN_CLOSE",
] as const;

const keyPattern = /^[A-Z][A-Z0-9_]{0,79}$/;

export const venueFunctionKeys: ReadonlySet<string> = new Set([...delegablePermissions, ...extraVenueKeys]);

export function normalizeFunctionName(name: string): string {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 80) {
        throw new VenueAccessError(400, "PERMISSION_FUNCTION_INPUT", "Confira o nome da função.");
    }
    return trimmed;
}

export function normalizeFunctionPermissions(keys: readonly string[]): string[] {
    const unique = [...new Set(keys.map((key) => key.trim()).filter(Boolean))];
    if (unique.length === 0 || unique.length > 120 || unique.some((key) => !keyPattern.test(key) || !venueFunctionKeys.has(key))) {
        throw new VenueAccessError(400, "PERMISSION_FUNCTION_KEY", "Há uma permissão que esta função não pode ter.");
    }
    return unique;
}
