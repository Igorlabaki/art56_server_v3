import { Prisma, PrismaClient } from "@prisma/client";
import { resolveMinimumPrice } from "../../functions/resolve-minimum-price";
import { wallClockNow } from "../../functions/report-visit-study";

const DAY = 86_400_000;
const NEARBY_DAYS = 7;
const PILOT_PRICE_REFERENCE_CENTS = 440_000;
const AR756_VENUE_ID = "8159e209-0057-4df3-ae72-855363c3b84e";

export type RankedRow = {
    proposalId: string;
    requestedStart: Date;
    requestedEnd: Date;
    eventCategory: string | null;
    type: string;
    guestNumber: number;
    amountCents: bigint | null;
    createdAt: Date;
    score: bigint;
    reviewPriority: bigint;
    distance: bigint;
    intention: bigint;
    recency: bigint;
    economic: bigint;
    priceReview: bigint;
    hoursReview: bigint;
    optionsReview: bigint;
};

type Query = {
    venueId: string;
    venue: { minimumPrice: number | null; maxGuest: number | null; openingHour: string | null; closingHour: string | null };
    mode: "exact" | "nearby";
    target: Date;
    targetEnd: Date;
    today: Date;
    wallNow: Date;
    asOf: number;
    limit: number;
    cursor?: { reviewPriority: number; score: number; distance: number; createdAt: string; proposalId: string };
};

export async function listRankedOpportunities(db: PrismaClient, query: Query) {
    const { cursor, venue, venueId, mode, target, targetEnd, today, wallNow, asOf, limit } = query;
    const periods = await db.minimumPricePeriod.findMany({
        where: { venueId },
        select: { rentalCategoryId: true, price: true, startDay: true, endDay: true },
    });
    const byCategory = new Map<string | null, typeof periods>();
    for (const period of periods) {
        const group = byCategory.get(period.rentalCategoryId) ?? [];
        group.push(period);
        byCategory.set(period.rentalCategoryId, group);
    }
    const generalFloor = Math.round(100 * resolveMinimumPrice({
        minimumPrice: venue.minimumPrice, periods: byCategory.get(null), startDate: target,
    }));
    const seasonal = [...byCategory].flatMap(([id, rules]) => {
        if (!id) return [];
        const price = resolveMinimumPrice({ startDate: target, periods: rules });
        return price > 0 ? [Prisma.sql`WHEN p.rentalCategoryId = ${id} THEN ${Math.round(price * 100)}`] : [];
    });
    const categoryFloor = seasonal.length
        ? Prisma.sql`CASE ${Prisma.join(seasonal, " ")} ELSE COALESCE(rental.minimumCents, 0) END`
        : Prisma.sql`COALESCE(rental.minimumCents, 0)`;
    const floor = Prisma.sql`CASE WHEN rental.id IS NULL THEN ${generalFloor} ELSE ${categoryFloor} END`;
    const pilot = venueId === AR756_VENUE_ID;
    const nearby = mode === "nearby";
    const rangeStart = nearby ? new Date(Math.max(+today, +target - NEARBY_DAYS * DAY)) : target;
    const rangeEnd = nearby ? new Date(+targetEnd + NEARBY_DAYS * DAY) : targetEnd;
    const shift = Prisma.sql`DATEDIFF(${target}, p.startDate)`;
    const slotStart = nearby ? Prisma.sql`TIMESTAMPADD(DAY, ${shift}, p.startDate)` : Prisma.sql`p.startDate`;
    const slotEnd = nearby ? Prisma.sql`TIMESTAMPADD(DAY, ${shift}, p.endDate)` : Prisma.sql`p.endDate`;
    const scoreDay = wallClockNow(new Date(asOf));
    const utcOffsetMinutes = Math.round((+scoreDay - asOf) / 60_000);
    const after = cursor ? Prisma.sql`WHERE (
        reviewPriority > ${cursor.reviewPriority}
        OR (reviewPriority = ${cursor.reviewPriority} AND score < ${cursor.score})
        OR (reviewPriority = ${cursor.reviewPriority} AND score = ${cursor.score}
            AND (distance > ${cursor.distance} OR (distance = ${cursor.distance}
                AND (createdAt < ${new Date(cursor.createdAt)}
                    OR (createdAt = ${new Date(cursor.createdAt)} AND proposalId > ${cursor.proposalId})))))
    )
    ` : Prisma.empty;

    return db.$queryRaw<RankedRow[]>(Prisma.sql`
        WITH candidates AS (
            SELECT p.id AS proposalId, p.startDate AS requestedStart, p.endDate AS requestedEnd,
                   p.eventCategory, p.type, p.guestNumber, p.createdAt, p.knowsVenue,
                   CASE WHEN p.totalAmount > 0 THEN CAST(ROUND(p.totalAmount * 100) AS SIGNED) END AS amountCents,
                   ${floor} AS floorCents, ABS(${shift}) AS distance,
                   ${slotStart} AS slotStart, ${slotEnd} AS slotEnd,
                   EXISTS (SELECT 1 FROM proposal_option_set opts WHERE opts.proposalId = p.id
                       AND opts.publishedRevision > 0 AND opts.published IS NOT NULL) AS optionsReview,
                   (SELECT MAX(v.endDate) FROM dataEvent v
                    WHERE v.venueId = p.venueId AND v.proposalId = p.id AND v.type = 'VISIT'
                      AND v.endDate > v.startDate AND v.endDate <= ${scoreDay}) AS lastVisit
            FROM proposal p
            LEFT JOIN venue_rental_category rental ON rental.id = p.rentalCategoryId AND rental.venueId = p.venueId
            WHERE p.venueId = ${venueId} AND p.startDate >= ${rangeStart} AND p.startDate < ${rangeEnd}
              AND p.startDate >= ${wallNow} AND p.endDate > p.startDate AND p.guestNumber > 0
              AND p.approved = false AND COALESCE(p.paid, false) = false AND COALESCE(p.amountPaid, 0) <= 0
              AND (${venue.maxGuest ?? 0} <= 0 OR p.guestNumber <= ${venue.maxGuest ?? 0})
              AND (p.email LIKE '%_@_%._%' OR LENGTH(REGEXP_REPLACE(p.whatsapp, '[^0-9]', '')) BETWEEN 10 AND 15)
              AND NOT EXISTS (SELECT 1 FROM payment pm WHERE pm.proposalId = p.id)
              AND NOT EXISTS (SELECT 1 FROM dataEvent booked WHERE booked.venueId = p.venueId
                  AND booked.proposalId = p.id AND booked.type IN ('EVENT','PRODUCTION','BARTER','OVERNIGHT'))
              ${nearby ? Prisma.sql`AND (p.startDate < ${target} OR p.startDate >= ${targetEnd})` : Prisma.empty}
        ), factors AS (
            SELECT c.*,
                   CASE WHEN lastVisit IS NOT NULL AND DATEDIFF(${scoreDay}, lastVisit) <= 60 THEN 45
                        WHEN lastVisit IS NOT NULL THEN 20 WHEN knowsVenue THEN 10 ELSE 0 END AS intention,
                   CASE WHEN DATEDIFF(${scoreDay}, TIMESTAMPADD(MINUTE, ${utcOffsetMinutes}, createdAt)) <= 21 THEN 30
                        WHEN DATEDIFF(${scoreDay}, TIMESTAMPADD(MINUTE, ${utcOffsetMinutes}, createdAt)) <= 45 THEN 20
                        WHEN DATEDIFF(${scoreDay}, TIMESTAMPADD(MINUTE, ${utcOffsetMinutes}, createdAt)) <= 60 THEN 10 ELSE 0 END AS recency,
                   GREATEST(floorCents, ${pilot ? PILOT_PRICE_REFERENCE_CENTS : 0}) AS referenceCents,
                   (amountCents IS NULL OR amountCents < floorCents) AS priceReview,
                   (COALESCE(TIME(slotStart) < CAST(${venue.openingHour} AS TIME), false)
                    OR COALESCE(slotEnd > TIMESTAMP(DATE(slotStart), CAST(${venue.closingHour} AS TIME)), false)) AS hoursReview
            FROM candidates c
            WHERE slotStart >= ${wallNow}
              AND (c.slotEnd <= ${targetEnd}
                  OR NOT EXISTS (SELECT 1 FROM dataEvent d
                      WHERE d.venueId = ${venueId} AND d.endDate > d.startDate
                          AND d.startDate < c.slotEnd AND d.endDate > ${targetEnd}))
        ), priced AS (
            SELECT f.*,
                   CASE WHEN ${nearby} OR priceReview OR referenceCents <= 0 THEN 0
                        WHEN amountCents * 2 <= referenceCents * 3 THEN 20
                        WHEN amountCents <= referenceCents * 2 THEN 14 ELSE 8 END AS economic,
                   CASE WHEN ${pilot} AND eventCategory = 'CORPORATE' AND guestNumber <= 60 THEN 5 ELSE 0 END AS profile
            FROM factors f
        ), ranked AS (
            SELECT priced.*, (priceReview OR hoursReview OR optionsReview) AS reviewPriority,
                   intention + recency + economic + profile AS score
            FROM priced
        )
        SELECT proposalId, requestedStart, requestedEnd, eventCategory, type, guestNumber, amountCents, createdAt,
               score, reviewPriority, distance, intention, recency, economic, priceReview, hoursReview, optionsReview
        FROM ranked ${after}
        ORDER BY reviewPriority ASC, score DESC, distance ASC, createdAt DESC, proposalId ASC
        LIMIT ${limit}
    `);
}
