import { createHash } from "crypto";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { partnerDigestEquals } from "../../functions/partner-credential";
import { currentCommissionCycle, netCommissionPaid, pendingCommissionCents } from "../partners/commission-cycle";
import { opaqueRef } from "../partners/portal";
import { sellerCivilDate } from "./seller-report-tabs";

const PAGE_MAX = 20;

export class InvalidSellerCommissionCursor extends Error {
    constructor() {
        super("Paginação inválida.");
        this.name = "InvalidSellerCommissionCursor";
    }
}

export const sellerCommissionQuery = z.object({
    limit: z.coerce.number().int().min(1).max(PAGE_MAX).optional(),
    cursor: z.string().min(1).max(512).optional(),
}).strict();

export type SellerCommissionQuery = z.infer<typeof sellerCommissionQuery>;

export type SellerCommissionItem = {
    ref: string;
    event: string;
    closedDate: string;
    rateBps: number;
    amount: string;
    pendingAmount: string;
    status: "DUE" | "PAID";
};

export type SellerCommissionPage = { items: SellerCommissionItem[]; nextCursor: string | null };

type Cycle = {
    cycle: number;
    endedAt: Date | null;
    status: "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW";
    dueCents: bigint;
    rateBps: number;
    closedAt: Date;
    movements: Array<{ kind: "PAY" | "REVERSE"; amountCents: bigint }>;
};

export type SellerCommissionSource = {
    referralId: string;
    event: string;
    cycles: Cycle[];
};

type Approved = {
    referralId: string;
    event: string;
    closedAt: Date;
    rateBps: number;
    dueCents: bigint;
    pendingCents: bigint;
    status: "DUE" | "PAID";
};

function bindOf(scope: { partnershipId: string; venueId: string }): string {
    return createHash("sha256").update(`commissions:${scope.partnershipId}:${scope.venueId}`, "utf8").digest("hex").slice(0, 16);
}

function encodeCursor(payload: { bind: string; closedDate: string; ref: string }): string {
    return Buffer.from(JSON.stringify({ v: 1, ...payload }), "utf8").toString("base64url");
}

function decodeCursor(raw: string): { bind: string; closedDate: string; ref: string } | null {
    try {
        const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
            v?: number;
            bind?: string;
            closedDate?: string;
            ref?: string;
        };
        if (parsed.v !== 1 || !parsed.bind || !parsed.closedDate || !parsed.ref || parsed.bind.length !== 16) return null;
        return { bind: parsed.bind, closedDate: parsed.closedDate, ref: parsed.ref };
    } catch {
        return null;
    }
}

export function selectApprovedCommissions(rows: SellerCommissionSource[]): Approved[] {
    const approved: Approved[] = [];
    for (const row of rows) {
        const current = currentCommissionCycle(row.cycles);
        if (!current || (current.status !== "DUE" && current.status !== "PAID")) continue;
        const paid = netCommissionPaid(current.movements);
        approved.push({
            referralId: row.referralId,
            event: row.event,
            closedAt: current.closedAt,
            rateBps: current.rateBps,
            dueCents: current.dueCents,
            pendingCents: pendingCommissionCents(current.status, current.dueCents, paid),
            status: current.status,
        });
    }
    return approved;
}

export function pageSellerCommissions(
    scope: { partnershipId: string; venueId: string },
    rows: SellerCommissionSource[],
    input: SellerCommissionQuery,
): SellerCommissionPage {
    const pageSize = input.limit ?? PAGE_MAX;
    const sorted = selectApprovedCommissions(rows).map((row) => ({
        ...row,
        ref: opaqueRef(row.referralId),
        closedDate: sellerCivilDate(row.closedAt),
    })).sort((left, right) => {
        if (left.closedDate !== right.closedDate) return left.closedDate < right.closedDate ? 1 : -1;
        if (left.ref === right.ref) return 0;
        return left.ref < right.ref ? 1 : -1;
    });
    let start = 0;
    if (input.cursor) {
        const decoded = decodeCursor(input.cursor);
        const bind = bindOf(scope);
        if (!decoded || !partnerDigestEquals(Buffer.from(decoded.bind), Buffer.from(bind))) throw new InvalidSellerCommissionCursor();
        const index = sorted.findIndex((row) => row.closedDate === decoded.closedDate && row.ref === decoded.ref);
        if (index < 0) throw new InvalidSellerCommissionCursor();
        start = index + 1;
    }
    const page = sorted.slice(start, start + pageSize);
    const last = page[page.length - 1];
    return {
        items: page.map((row) => ({
            ref: row.ref,
            event: row.event,
            closedDate: row.closedDate,
            rateBps: row.rateBps,
            amount: row.dueCents.toString(),
            pendingAmount: row.pendingCents.toString(),
            status: row.status,
        })),
        nextCursor: start + pageSize < sorted.length && last
            ? encodeCursor({ bind: bindOf(scope), closedDate: last.closedDate, ref: last.ref })
            : null,
    };
}

export async function listSellerCommissions(
    db: PrismaClient,
    scope: { partnershipId: string; venueId: string },
    input: SellerCommissionQuery,
): Promise<SellerCommissionPage> {
    const rows = await db.referral.findMany({
        where: { partnershipId: scope.partnershipId, venueId: scope.venueId },
        select: {
            id: true,
            proposal: { select: { eventCategory: true, type: true } },
            commissions: {
                select: {
                    cycle: true,
                    endedAt: true,
                    status: true,
                    dueCents: true,
                    rateBps: true,
                    closedAt: true,
                    movements: { select: { kind: true, amountCents: true } },
                },
            },
        },
    });
    return pageSellerCommissions(scope, rows.map((row) => ({
        referralId: row.id,
        event: row.proposal.eventCategory ?? row.proposal.type,
        cycles: row.commissions,
    })), input);
}
