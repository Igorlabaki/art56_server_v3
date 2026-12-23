import type { Prisma, PrismaClient } from "@prisma/client";
import { wallClockDateIsoFromDate } from "../../functions/wall-clock-datetime";
import { opaqueRef } from "../../use-cases/partners/portal";
import { activeSellerPartnership } from "../../use-cases/sellers/seller-account";
import {
    aggregateSellerBudgets, aggregateSellerCommissions, aggregateSellerEvents, sellerCivilDate,
    sellerDateBoundary, sellerReportWindow, SellerReportScope, SellerTabQuery, SellerTabReport,
} from "../../use-cases/sellers/seller-report-tabs";

export async function readSellerTab(
    db: PrismaClient,
    scope: SellerReportScope,
    query: SellerTabQuery,
    now = new Date(),
): Promise<SellerTabReport | null> {
    const started = Date.now();
    const report = await db.$transaction<SellerTabReport | null>(async (tx) => {
        const seller = await tx.partnership.findFirst({
            where: {
                id: scope.partnershipId, venueId: scope.venueId, sellerAccountId: scope.sellerAccountId,
                ...activeSellerPartnership,
                OR: [{ sellerAccountId: null }, { sellerAccount: { is: { suspendedAt: null } } }],
            },
            select: {
                sellerActivatedAt: true,
                venue: {
                    select: {
                        name: true,
                        logoUrl: true,
                        slogan: true,
                        proposalPrimaryColor: true,
                        proposalSecondaryColor: true,
                        proposalTextColor: true,
                    },
                },
            },
        });
        if (!seller) return null;
        const window = sellerReportWindow(query, seller.sellerActivatedAt);
        const common = {
            ...window,
            venueName: seller.venue.name,
            logoUrl: seller.venue.logoUrl,
            slogan: seller.venue.slogan,
            proposalPrimaryColor: seller.venue.proposalPrimaryColor,
            proposalSecondaryColor: seller.venue.proposalSecondaryColor,
            proposalTextColor: seller.venue.proposalTextColor,
        };
        if (!window.period.start || !seller.sellerActivatedAt) return { ...common, tab: query.tab, data: null };
        const { start, end } = window.period;
        const since = seller.sellerActivatedAt;
        const today = sellerCivilDate(now);
        const daily = Boolean(query.month);
        const referral: Prisma.ReferralWhereInput = {
            venueId: scope.venueId, partnershipId: scope.partnershipId,
            attributedAt: { gte: since }, proposal: { venueId: scope.venueId },
        };

        if (query.tab === "orcamentos") {
            const startAt = sellerDateBoundary(start);
            const rows = await tx.referral.findMany({
                where: {
                    ...referral,
                    attributedAt: { gte: since > startAt ? since : startAt, lt: sellerDateBoundary(end) },
                },
                select: { attributedAt: true, proposal: { select: { approved: true, eventCategory: true } } },
            });
            return { ...common, tab: query.tab, data: aggregateSellerBudgets(rows.map((row) => ({
                date: sellerCivilDate(row.attributedAt), approved: row.proposal.approved, category: row.proposal.eventCategory,
            })), daily) };
        }

        if (query.tab === "eventos") {
            const rows = await tx.referral.findMany({
                where: { ...referral, proposal: {
                    venueId: scope.venueId, approved: true,
                    startDate: { gte: new Date(`${start}T00:00:00Z`), lt: new Date(`${end}T00:00:00Z`) },
                } },
                select: { id: true, proposal: { select: { startDate: true, eventCategory: true, guestNumber: true } } },
            });
            return { ...common, tab: query.tab, data: aggregateSellerEvents(rows.map((row) => ({
                reference: row.id, date: wallClockDateIsoFromDate(row.proposal.startDate),
                guestCount: row.proposal.guestNumber, category: row.proposal.eventCategory,
            })), daily, today) };
        }

        const selectedDates = { gte: start, lt: end };
        const openDue = { status: "DUE", endedAt: null } as const;
        const rows = await tx.partnerCommission.findMany({
            where: {
                venueId: scope.venueId, referral,
                OR: [
                    openDue,
                    { closedAt: { gte: sellerDateBoundary(start), lt: sellerDateBoundary(end) } },
                    { movements: { some: { venueId: scope.venueId, effectiveDate: selectedDates } } },
                ],
            },
            select: {
                id: true, basisCents: true, dueCents: true, status: true, rateBps: true, rateOrigin: true, closedAt: true, endedAt: true,
                referral: { select: { id: true, proposal: { select: { eventCategory: true, type: true } } } },
                movements: {
                    where: { venueId: scope.venueId, OR: [
                        { effectiveDate: selectedDates },
                        { effectiveDate: { lte: today }, commission: openDue },
                    ] },
                    select: { id: true, kind: true, effectiveDate: true, amountCents: true },
                },
            },
        });
        return { ...common, tab: query.tab, data: aggregateSellerCommissions(rows.map((row) => ({
            ...row, reference: row.referral.id,
            eventLabel: row.referral.proposal.eventCategory ?? row.referral.proposal.type,
            publicRef: opaqueRef(row.referral.id),
            category: row.referral.proposal.eventCategory,
            closedDate: sellerCivilDate(row.closedAt), endedDate: row.endedAt ? sellerCivilDate(row.endedAt) : null,
        })), query, start, end, today, `${scope.venueId}:${scope.partnershipId}`) };
    });
    if (report) console.info(JSON.stringify({
        event: "seller_report", tab: query.tab, status: report.status, durationMs: Date.now() - started,
    }));
    return report;
}
