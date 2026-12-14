import { createHash } from "node:crypto";
import { z } from "zod";
import { localDateParts, zonedMidnight } from "../../functions/local-date";

const tabs = ["orcamentos", "eventos", "comissoes"] as const;
export type SellerReportTab = typeof tabs[number];
export type SellerTabQuery = { year: string; month: string; tab: SellerReportTab; cursor?: string };
export type SellerReportScope = { venueId: string; partnershipId: string; sellerAccountId?: string };
export const sellerReportQuerySchema = z.object({
    year: z.string().regex(/^\d{4}$/),
    month: z.string().regex(/^$|^(0[1-9]|1[0-2])$/).default(""),
    tab: z.enum(tabs).optional(),
    cursor: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).refine((query) => !query.cursor || query.tab === "comissoes")
    .refine((query) => !query.tab || (Number(query.year) >= 1900 && Number(query.year) <= 9998));

export class InvalidSellerReportCursor extends Error {}

export type SellerTabReport = ReturnType<typeof sellerReportWindow> & { venueName: string } & (
    | { tab: SellerReportTab; data: null }
    | { tab: "orcamentos"; data: ReturnType<typeof aggregateSellerBudgets> }
    | { tab: "eventos"; data: ReturnType<typeof aggregateSellerEvents> }
    | { tab: "comissoes"; data: ReturnType<typeof aggregateSellerCommissions> }
);

export function sellerCivilDate(date: Date): string {
    const { year, month, day } = localDateParts(date);
    return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

export function sellerReportWindow(query: SellerTabQuery, activatedAt: Date | null) {
    const start = `${query.year}-${query.month || "01"}-01`;
    const month = query.month ? Number(query.month) : null;
    const nextYear = String(Number(query.year) + 1).padStart(4, "0");
    const end = month && month < 12 ? `${query.year}-${String(month + 1).padStart(2, "0")}-01` : `${nextYear}-01-01`;
    const activeSince = activatedAt ? sellerCivilDate(activatedAt) : null;
    const effectiveStart = activeSince && activeSince > start ? activeSince : start;
    const status = !activeSince ? "activation-unknown" : end <= activeSince ? "before-activation" : "ok";
    return {
        activeSince,
        status,
        period: { year: query.year, month, start: status === "ok" ? effectiveStart : null, end },
    } as const;
}

export function sellerDateBoundary(iso: string): Date {
    const [year, month, day] = iso.split("-").map(Number);
    return zonedMidnight(year, month, day);
}

type Budget = { date: string; approved: boolean; category: string | null };
type Event = { reference: string; date: string; guestCount: number; category: string | null };

function categoryCounts(rows: { category: string | null }[]) {
    const counts = new Map<string | null, number>();
    for (const { category } of rows) counts.set(category, (counts.get(category) ?? 0) + 1);
    return Array.from(counts, ([category, count]) => ({ category, count }))
        .sort((left, right) => right.count - left.count || (left.category ?? "").localeCompare(right.category ?? ""));
}

function seriesKey(date: string, daily: boolean) {
    return daily ? date : date.slice(0, 7);
}

export function aggregateSellerBudgets(rows: Budget[], daily: boolean) {
    const points = new Map<string, { date: string; indicated: number; approved: number }>();
    let approved = 0;
    for (const row of rows) {
        const date = seriesKey(row.date, daily);
        const point = points.get(date) ?? { date, indicated: 0, approved: 0 };
        point.indicated += 1;
        if (row.approved) {
            approved += 1;
            point.approved += 1;
        }
        points.set(date, point);
    }
    return {
        indicated: rows.length, approved, conversionRate: rows.length ? approved / rows.length : null,
        series: Array.from(points.values()).sort(byDate),
        categories: categoryCounts(rows),
    };
}

function byDate(left: { date: string }, right: { date: string }) {
    return left.date.localeCompare(right.date);
}

export function aggregateSellerEvents(rows: Event[], daily: boolean, today: string) {
    const points = new Map<string, number>();
    let guestCount = 0;
    for (const row of rows) {
        const date = seriesKey(row.date, daily);
        points.set(date, (points.get(date) ?? 0) + 1);
        guestCount += row.guestCount;
    }
    return {
        confirmed: rows.length, guestCount, categories: categoryCounts(rows),
        series: Array.from(points, ([date, confirmed]) => ({ date, confirmed })).sort(byDate),
        upcoming: rows.filter((row) => row.date >= today)
            .sort((left, right) => byDate(left, right) || left.reference.localeCompare(right.reference))
            .slice(0, 5).map(({ reference, date, category }) => ({ reference, date, category })),
    };
}

type Commission = {
    id: string;
    reference: string;
    category: string | null;
    closedDate: string;
    endedDate: string | null;
    status: "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW";
    rateBps: number;
    basisCents: bigint;
    dueCents: bigint;
    movements: { id: string; kind: "PAY" | "REVERSE"; effectiveDate: string; amountCents: bigint }[];
};

export function aggregateSellerCommissions(
    rows: Commission[], query: SellerTabQuery, start: string, end: string, today: string, scope: string,
) {
    type Point = { date: string; generatedCents: bigint; netReceivedCents: bigint };
    const points = new Map<string, Point>();
    const pointFor = (at: string): Point => {
        const date = seriesKey(at, Boolean(query.month));
        const point = points.get(date) ?? { date, generatedCents: 0n, netReceivedCents: 0n };
        points.set(date, point);
        return point;
    };
    const within = (date: string) => date >= start && date < end;
    let generated = 0n;
    let received = 0n;
    let pending = 0n;
    const items = rows.flatMap((row) => {
        const details = {
            reference: row.reference, category: row.category, status: row.status, rateBps: row.rateBps,
            basisCents: row.basisCents.toString(), endedDate: row.endedDate,
        };
        const item = (id: string, date: string, kind: "ACCRUAL" | "PAY" | "REVERSE", amount: bigint) => ({
            ...details, id, date, kind, amountCents: amount.toString(),
        });
        const result = [];
        if (within(row.closedDate)) {
            generated += row.dueCents;
            pointFor(row.closedDate).generatedCents += row.dueCents;
            result.push(item(row.id, row.closedDate, "ACCRUAL", row.dueCents));
        }
        let paidToDate = 0n;
        for (const movement of row.movements) {
            const amount = movement.kind === "PAY" ? movement.amountCents : -movement.amountCents;
            if (movement.effectiveDate <= today) paidToDate += amount;
            if (!within(movement.effectiveDate)) continue;
            received += amount;
            pointFor(movement.effectiveDate).netReceivedCents += amount;
            result.push(item(movement.id, movement.effectiveDate, movement.kind, amount));
        }
        const due = row.dueCents - paidToDate;
        if (row.status === "DUE" && !row.endedDate && row.closedDate <= today && due > 0n) pending += due;
        return result;
    }).sort((left, right) => byDate(right, left) || left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id));
    const token = (item: typeof items[number]) => createHash("sha256")
        .update(JSON.stringify([scope, query.year, query.month, item.kind, item.id])).digest("hex");
    const cursorIndex = query.cursor ? items.findIndex((item) => token(item) === query.cursor) : -1;
    if (query.cursor && cursorIndex === -1) throw new InvalidSellerReportCursor();
    const offset = cursorIndex + 1;
    const page = items.slice(offset, offset + 10);
    return {
        generatedCents: generated.toString(), netReceivedCents: received.toString(),
        currentPendingCents: pending.toString(), balanceAsOf: today,
        series: Array.from(points.values()).sort(byDate).map((point) => ({
            date: point.date, generatedCents: point.generatedCents.toString(), netReceivedCents: point.netReceivedCents.toString(),
        })),
        statement: {
            items: page.map(({ id, kind, ...rest }) => ({ ...rest, kind, rowKey: token({ ...rest, id, kind }) })),
            nextCursor: items.length > offset + page.length ? token(page[page.length - 1]) : null,
        },
    };
}
