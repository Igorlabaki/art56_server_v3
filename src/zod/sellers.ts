import { z, ZodError, ZodIssueCode } from "zod";
import { CNPJ_FORMAT, normalizeCnpj } from "../functions/owner-document";

const rawSchema = z.object({
    name: z.string().trim().max(120).optional().default(""),
    legalName: z.string().trim().min(1).max(120),
    whatsapp: z.string().trim().min(1).max(30),
    email: z.string().trim().max(120).nullable().optional(),
    pix: z.string().trim().min(1).max(77),
    document: z.string().trim().min(1).max(32),
    holderName: z.string().trim().max(120).nullable().optional(),
    partnerContactId: z.string().min(1).max(191).nullable(),
    enabled: z.boolean(),
    rateBps: z.number().int().min(0).max(10000).nullable(),
}).strict();

const updateRawSchema = rawSchema.extend({ expectedVersion: z.number().int().min(1) });

const publicRawSchema = z.object({
    name: z.string().trim().max(120).optional().default(""),
    legalName: z.string().trim().min(1).max(120),
    whatsapp: z.string().trim().min(1).max(30),
    email: z.string().trim().max(120).nullable().optional(),
    pix: z.string().trim().min(1).max(77),
    document: z.string().trim().min(1).max(32),
    holderName: z.string().trim().max(120).nullable().optional(),
}).strict();

export type SellerWrite = {
    name: string;
    legalName: string;
    whatsapp: string;
    email: string | null;
    pix: string;
    document: string;
    holderName: string | null;
    partnerContactId: string | null;
    enabled: boolean;
    rateBps: number | null;
};

export type SellerCommercialRow = {
    id: string;
    sellerName: string | null;
    contactId: string | null;
    enabled: boolean;
    rateBps: number | null;
    publicCode: string;
    version: number;
    contact: { name: string } | null;
};

export type SellerDetailRow = SellerCommercialRow & {
    sellerLegalName: string | null;
    sellerWhatsapp: string | null;
    sellerEmail: string | null;
    sellerPix: string | null;
    sellerDocument: string | null;
    sellerHolderName: string | null;
};

function invalid(path: string): never {
    throw new ZodError([{ code: ZodIssueCode.custom, path: [path], message: "Confira os dados do vendedor." }]);
}

function normalizeDocument(raw: string): string {
    const digits = raw.replace(/\D/g, "");
    if (/^\d{11}$/.test(digits) && digits.length === raw.replace(/[.\-\s]/g, "").length) return digits;
    const cnpj = normalizeCnpj(raw);
    if (CNPJ_FORMAT.test(cnpj)) return cnpj;
    invalid("document");
}

function normalizeEmail(raw: string | null | undefined): string | null {
    const email = raw?.trim() ?? "";
    if (!email) return null;
    const parsed = z.string().email().max(120).safeParse(email);
    if (!parsed.success) invalid("email");
    return parsed.data;
}

function normalizeHolder(raw: string | null | undefined, legalName: string): string | null {
    const holder = raw?.trim() ?? "";
    if (!holder || holder.toLocaleLowerCase("pt-BR") === legalName.toLocaleLowerCase("pt-BR")) return null;
    return holder;
}

function normalize(input: z.infer<typeof rawSchema>): SellerWrite {
    if (/\s/.test(input.pix)) invalid("pix");
    const whatsapp = input.whatsapp.replace(/\D/g, "");
    if (whatsapp.length < 10 || whatsapp.length > 13) invalid("whatsapp");
    return {
        name: input.name || input.legalName,
        legalName: input.legalName,
        whatsapp,
        email: normalizeEmail(input.email),
        pix: input.pix,
        document: normalizeDocument(input.document),
        holderName: normalizeHolder(input.holderName, input.legalName),
        partnerContactId: input.partnerContactId,
        enabled: input.enabled,
        rateBps: input.rateBps,
    };
}

export function parseSellerSettings(body: unknown): SellerWrite {
    return normalize(rawSchema.parse(body));
}

export function parseSellerPublicSignup(body: unknown): SellerWrite {
    const input = publicRawSchema.parse(body);
    return normalize({
        ...input,
        partnerContactId: null,
        enabled: false,
        rateBps: null,
    });
}

export function parseSellerUpdate(body: unknown): SellerWrite & { expectedVersion: number } {
    const input = updateRawSchema.parse(body);
    return { ...normalize(input), expectedVersion: input.expectedVersion };
}

export function sellerListMatch(q: string) {
    return {
        OR: [
            { sellerName: { contains: q } },
            { sellerLegalName: { contains: q } },
            { sellerName: null, contact: { name: { contains: q } } },
        ],
    };
}

export const sellerListStatuses = ["all", "active", "inactive"] as const;
export type SellerListStatus = (typeof sellerListStatuses)[number];

function queryBoolean(value: unknown) {
    if (value === undefined || value === null || value === "") return false;
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    return value;
}

export const sellerListQuerySchema = z.object({
    q: z.string().trim().max(120).optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    status: z.enum(sellerListStatuses).default("all"),
    summary: z.preprocess(queryBoolean, z.boolean()),
});

export function sellerPageWhere(venueId: string, q: string | undefined, status: SellerListStatus) {
    const name = q?.trim();
    return {
        venueId,
        ...(name ? sellerListMatch(name) : {}),
        ...(status === "active" ? { enabled: true } : status === "inactive" ? { enabled: false } : {}),
    };
}

export function sellerSummaryWhere(venueId: string, q: string | undefined) {
    return sellerPageWhere(venueId, q, "all");
}

export function sellerListSummary(active: number, inactive: number) {
    return { total: active + inactive, active, inactive };
}

export function serializeSellerCommercial(row: SellerCommercialRow) {
    return {
        sellerId: row.id,
        name: row.sellerName ?? row.contact?.name ?? "",
        partnerContactId: row.contactId,
        partnerName: row.contact?.name ?? null,
        enabled: row.enabled,
        rateBps: row.rateBps,
        publicCode: row.publicCode,
        version: row.version,
    };
}

export function serializeSellerDetail(row: SellerDetailRow) {
    return {
        ...serializeSellerCommercial(row),
        legalName: row.sellerLegalName,
        whatsapp: row.sellerWhatsapp,
        email: row.sellerEmail,
        pix: row.sellerPix,
        document: row.sellerDocument,
        holderName: row.sellerHolderName,
    };
}

export function sellerAuditSnapshot(row: { enabled: boolean; rateBps: number | null; contactId: string | null }) {
    return { enabled: row.enabled, rateBps: row.rateBps, linked: row.contactId !== null };
}
