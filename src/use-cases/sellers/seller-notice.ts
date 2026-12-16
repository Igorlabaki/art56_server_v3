import { Prisma } from "@prisma/client";
import { z } from "zod";
import { yearlyChange } from "../../functions/yearly-change";
import { opaqueRef } from "../partners/portal";

export const SELLER_NOTICE_KINDS = [
    "REFERRAL",
    "COMMISSION_DUE",
    "COMMISSION_PAID",
    "COMMISSION_REVIEW",
    "ACCESS_DISABLED",
    "INCENTIVE_OFFER",
] as const;

export type SellerNoticeKind = (typeof SELLER_NOTICE_KINDS)[number];

export const sellerNoticeQuery = z.object({
    q: z.string().trim().max(80).default(""),
    type: z.enum(["all", "proposal", "commission", "access", "incentive"]).default("all"),
    read: z.enum(["all", "read", "unread"]).default("all"),
    page: z.coerce.number().int().min(1).max(10000).default(1),
});

export const sellerNoticeReadBody = z.union([
    z.object({ ids: z.array(z.string().min(1).max(64)).max(50) }).strict(),
    z.object({ all: z.literal(true) }).strict(),
]);

export type SellerNoticeInput = {
    partnershipId: string;
    venueId: string;
    kind: SellerNoticeKind;
    sourceKey: string;
};

export type SellerNoticeRow = SellerNoticeInput & {
    id: string;
    createdAt: string;
    readAt: string | null;
};

export function sellerNoticeReferralId(row: Pick<SellerNoticeRow, "kind" | "sourceKey">): string | null {
    return row.kind === "REFERRAL" && row.sourceKey.startsWith("referral:") ? row.sourceKey.slice("referral:".length) || null : null;
}

function sellerNoticeType(kind: SellerNoticeKind) {
    if (kind === "REFERRAL") return "proposal";
    if (kind === "ACCESS_DISABLED") return "access";
    if (kind === "INCENTIVE_OFFER") return "incentive";
    return "commission";
}

type NoticeWriter = {
    sellerNotice?: {
        create: (args: { data: SellerNoticeInput }) => Promise<unknown>;
    };
};

export function sellerNoticePhrase(kind: SellerNoticeKind): string {
    if (kind === "REFERRAL") return "Novo orçamento por indicação";
    if (kind === "COMMISSION_DUE") return "Comissão a receber";
    if (kind === "COMMISSION_PAID") return "Comissão paga";
    if (kind === "COMMISSION_REVIEW") return "Comissão em revisão";
    if (kind === "INCENTIVE_OFFER") return "Nova oferta de comissão";
    return "Acesso desativado";
}

export async function recordSellerNotice(db: object, input: SellerNoticeInput): Promise<"created" | "exists" | "skipped"> {
    const writer = (db as NoticeWriter).sellerNotice;
    if (!writer) return "skipped";
    try {
        await writer.create({ data: input });
        return "created";
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "exists";
        if (typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002") {
            return "exists";
        }
        throw error;
    }
}

export function listSellerNotices(
    rows: SellerNoticeRow[],
    input: Partial<z.infer<typeof sellerNoticeQuery>> & { partnershipId: string; pageSize?: number; now?: Date },
) {
    const mine = rows.filter((row) => row.partnershipId === input.partnershipId).map((row) => {
        const referralId = sellerNoticeReferralId(row);
        return { ...row, reference: referralId ? opaqueRef(referralId) : null, text: sellerNoticePhrase(row.kind) };
    });
    const needle = (input.q ?? "").trim().toLocaleLowerCase("pt-BR");
    const read = input.read ?? "all";
    const filtered = mine.filter((row) => {
        if (input.type && input.type !== "all" && sellerNoticeType(row.kind) !== input.type) return false;
        if (read === "read" && !row.readAt) return false;
        if (read === "unread" && row.readAt) return false;
        if (!needle) return true;
        return row.text.toLocaleLowerCase("pt-BR").includes(needle) || Boolean(row.reference?.toLowerCase().includes(needle));
    });
    const sorted = filtered.slice().sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id));
    const pageSize = input.pageSize ?? 20;
    const page = input.page ?? 1;
    const start = (page - 1) * pageSize;
    const unread = mine.filter((row) => !row.readAt).length;
    const now = (input.now ?? new Date()).getTime();
    const timestamps = filtered.map((row) => Date.parse(row.createdAt));
    function window(days: number) {
        const duration = days * 86_400_000;
        const since = now - duration;
        const current = timestamps.filter((at) => at >= since && at <= now).length;
        const previous = timestamps.filter((at) => at >= since - duration && at < since).length;
        return { current, change: yearlyChange(current, previous) };
    }
    const day = window(1);
    const week = window(7);
    const month = window(30);
    return {
        items: sorted.slice(start, start + pageSize).map((row) => ({
            id: row.id,
            kind: row.kind,
            text: row.text,
            reference: row.reference,
            createdAt: row.createdAt,
            read: row.readAt !== null,
        })),
        summary: {
            total: mine.length,
            unread,
            read: mine.length - unread,
            last1Day: day.current,
            last7Days: week.current,
            last30Days: month.current,
            change: { last1Day: day.change, last7Days: week.change, last30Days: month.change },
        },
        total: filtered.length,
        page,
        totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
    };
}

export function markSellerNoticesRead(rows: SellerNoticeRow[], partnershipId: string, ids: string[], at: string): SellerNoticeRow[] {
    const wanted = new Set(ids);
    return rows.map((row) => {
        if (row.partnershipId !== partnershipId || !wanted.has(row.id) || row.readAt) return row;
        return { ...row, readAt: at };
    });
}
