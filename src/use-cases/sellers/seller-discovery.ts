import { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { closingDateTypes } from "../partners/reconcile";
import { activeSellerPartnership, SellerMarketError, sellerResourceMissing } from "./seller-account";
import { sellerSpaceVenueSelect } from "./seller-space-card";

export const SELLER_DISCOVERY_MIN_SAMPLE = 5;
export const marketId = z.string().trim().min(1).max(64);
export const marketPage = z.object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().max(700).optional(),
});
export const discoveryQuery = marketPage.extend({
    q: z.string().trim().max(120).optional(),
    city: z.string().trim().max(120).optional(),
    state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
    eventType: z.string().trim().max(80).optional(),
    guests: z.coerce.number().int().min(1).max(100000).optional(),
});

export const sellerPublication = z.object({
    expectedVersion: z.number().int().min(0),
    discoverable: z.boolean(),
    shareMetrics: z.boolean(),
    displayName: z.string().trim().min(1).max(120),
    city: z.string().trim().max(120).nullable(),
    state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullable(),
    eventTypes: z.string().trim().max(240).nullable(),
});
export const venuePublication = z.object({
    expectedVersion: z.number().int().min(0),
    acceptingApplications: z.boolean(),
    shareMetrics: z.boolean(),
    shareSellerMetrics: z.boolean(),
    linkTreeEnabled: z.boolean().optional(),
    eventTypes: z.string().trim().max(240).nullable(),
    rentalRange: z.string().trim().max(120).nullable(),
});

export function marketConflict(message = "O registro mudou. Atualize a página para continuar.", code = "STALE_VERSION") {
    return new SellerMarketError(409, code, message);
}

export function encodeMarketCursor(...fields: string[]) {
    return Buffer.from(JSON.stringify(fields)).toString("base64url");
}
export function readMarketCursor(cursor: string | undefined, length: number) {
    if (!cursor) return null;
    try {
        const values = z.array(z.string().max(254)).length(length).parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
        if (encodeMarketCursor(...values) !== cursor) throw new Error();
        return values;
    } catch {
        throw new SellerMarketError(400, "INVALID_CURSOR", "Cursor inválido.");
    }
}
export function datedMarketCursor(cursor?: string) {
    const values = readMarketCursor(cursor, 2);
    if (!values) return null;
    const [date, id] = values;
    const updatedAt = new Date(date);
    if (!id || !Number.isFinite(updatedAt.getTime()) || updatedAt.toISOString() !== date) {
        throw new SellerMarketError(400, "INVALID_CURSOR", "Cursor inválido.");
    }
    return { updatedAt, id };
}

export async function readSellerPublication(db: PrismaClient, accountId: string) {
    const account = await db.sellerAccount.findUniqueOrThrow({ where: { id: accountId }, select: { displayName: true, profile: true } });
    return { discoverable: false, shareMetrics: false, city: null, state: null, eventTypes: null, version: 0, ...account.profile, displayName: account.displayName };
}
export async function updateSellerPublication(db: PrismaClient, accountId: string, input: z.infer<typeof sellerPublication>) {
    return db.$transaction(async (tx) => {
        const { expectedVersion, displayName, ...config } = input;
        const row = await tx.sellerDiscoveryProfile.upsert({
            where: { sellerAccountId: accountId }, create: { sellerAccountId: accountId }, update: {},
        });
        const changed = await tx.sellerDiscoveryProfile.updateMany({
            where: { sellerAccountId: accountId, version: expectedVersion },
            data: { ...config, version: { increment: 1 } },
        });
        if (!changed.count) throw marketConflict();
        await tx.sellerAccount.update({ where: { id: accountId }, data: { displayName } });
        await tx.sellerDiscoveryEvent.create({
            data: { actorKind: "SELLER", actorId: accountId, profileId: accountId, version: expectedVersion + 1, published: config.discoverable },
        });
        return { ...row, ...config, displayName, version: expectedVersion + 1 };
    });
}

export async function readVenuePublication(db: PrismaClient, venueId: string) {
    return await db.venueSellerRecruitment.findUnique({ where: { venueId } }) ?? {
        venueId, version: 0, acceptingApplications: false, shareMetrics: false, shareSellerMetrics: false,
        linkTreeEnabled: false, eventTypes: null, rentalRange: null,
    };
}
export async function updateVenuePublication(db: PrismaClient, venueId: string, userId: string, input: z.infer<typeof venuePublication>) {
    return db.$transaction(async (tx) => {
        const { expectedVersion, ...config } = input;
        await tx.venueSellerRecruitment.upsert({ where: { venueId }, create: { venueId }, update: {} });
        const changed = await tx.venueSellerRecruitment.updateMany({
            where: { venueId, version: expectedVersion },
            data: { ...config, version: { increment: 1 } },
        });
        if (!changed.count) throw marketConflict();
        await tx.sellerDiscoveryEvent.create({
            data: { actorKind: "VENUE", actorId: userId, profileId: venueId, version: expectedVersion + 1, published: config.acceptingApplications },
        });
        return tx.venueSellerRecruitment.findUniqueOrThrow({ where: { venueId } });
    });
}

const venueCard = { id: true, name: true, city: true, state: true, logoUrl: true, maxGuest: true } as const;
const accountCard = { id: true, displayName: true, createdAt: true } as const;

export async function discoverVenues(db: PrismaClient, query: z.infer<typeof discoveryQuery>, sellerAccountId: string) {
    const cursor = readMarketCursor(query.cursor, 2);
    const where: Prisma.VenueWhereInput = {
        city: query.city ? { startsWith: query.city } : undefined,
        state: query.state,
        name: query.q ? { startsWith: query.q } : undefined,
        maxGuest: query.guests ? { gte: query.guests } : undefined,
        sellerRecruitment: { is: { acceptingApplications: true, eventTypes: query.eventType ? { contains: query.eventType } : undefined } },
    };
    return db.$transaction(async (tx) => {
        const [rows, matchedSpaces, cityRows, openByVenue] = await Promise.all([
            tx.venue.findMany({
                where: { ...where, OR: cursor ? [{ name: { gt: cursor[0] } }, { name: cursor[0], id: { gt: cursor[1] } }] : undefined },
                orderBy: [{ name: "asc" }, { id: "asc" }], take: query.limit + 1,
                select: { ...venueCard, ...sellerSpaceVenueSelect, sellerRecruitment: { select: { eventTypes: true } } },
            }),
            tx.venue.count({ where }),
            tx.venue.groupBy({ by: ["city", "state"], where }),
            tx.sellerApplication.groupBy({
                by: ["venueId"], where: { sellerAccountId, status: { in: ["PENDING_RESPONSE", "COUNTERED"] } }, _count: { _all: true },
            }),
        ]);
        const cities = new Set<string>();
        for (const row of cityRows) {
            const city = row.city.trim().toLocaleLowerCase("pt-BR");
            const state = row.state.trim().toUpperCase();
            if (city && state) cities.add(JSON.stringify([city, state]));
        }
        const openCounts = new Map(openByVenue.map((row) => [row.venueId, row._count._all]));
        const venuesWithOpen = openCounts.size ? await tx.venue.findMany({
            where: { ...where, id: { in: [...openCounts.keys()] } }, select: { id: true },
        }) : [];
        const openApplications = venuesWithOpen.reduce((total, row) => total + (openCounts.get(row.id) ?? 0), 0);
        const items = rows.slice(0, query.limit).map(({ sellerRecruitment, ...row }) => ({ ...row, eventTypes: sellerRecruitment?.eventTypes }));
        const last = items.at(-1);
        return {
            items,
            nextCursor: rows.length > query.limit && last ? encodeMarketCursor(last.name, last.id) : null,
            summary: { matchedSpaces, matchedCities: cities.size, openApplications },
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

export async function discoverSellers(db: PrismaClient, query: z.infer<typeof discoveryQuery>) {
    const cursor = readMarketCursor(query.cursor, 2);
    const rows = await db.sellerAccount.findMany({
        where: {
            suspendedAt: null, displayName: query.q ? { startsWith: query.q } : { not: null },
            profile: { is: { discoverable: true, city: query.city ? { startsWith: query.city } : undefined,
                state: query.state, eventTypes: query.eventType ? { contains: query.eventType } : undefined } },
            OR: cursor ? [{ displayName: { gt: cursor[0] } }, { displayName: cursor[0], id: { gt: cursor[1] } }] : undefined,
        },
        orderBy: [{ displayName: "asc" }, { id: "asc" }], take: query.limit + 1,
        select: { ...accountCard, profile: { select: { city: true, state: true, eventTypes: true } } },
    });
    const items = rows.slice(0, query.limit).map(({ profile, createdAt: _createdAt, ...row }) => ({ ...row, ...profile }));
    const last = items.at(-1);
    return { items, nextCursor: rows.length > query.limit && last ? encodeMarketCursor(last.displayName ?? "", last.id) : null };
}

export function metricWindow(asOf: Date) {
    return { windowStart: new Date(asOf.getTime() - 90 * 86400000), windowEnd: asOf, asOf };
}

export function profileMetrics(input: { requests: number; closed: number; minSample: number; isNew?: boolean; available?: boolean }, asOf: Date) {
    const window = metricWindow(asOf);
    if (input.available === false || !Number.isSafeInteger(input.minSample) || input.minSample < 1) {
        return { ...window, state: "UNAVAILABLE" as const };
    }
    if (!input.requests && input.isNew) return { ...window, state: "NEW" as const };
    if (input.requests < input.minSample) return { ...window, state: "INSUFFICIENT_SAMPLE" as const };
    return {
        ...window, state: "AVAILABLE" as const, requests: input.requests, closed: input.closed,
        conversion: { numerator: input.closed, denominator: input.requests },
    };
}

async function discoveryMetrics(db: PrismaClient, where: Prisma.ProposalWhereInput, published: boolean, createdAt: Date | undefined, now = new Date()) {
    const minSample = SELLER_DISCOVERY_MIN_SAMPLE;
    if (!published) {
        return profileMetrics({ requests: 0, closed: 0, minSample, available: false }, now);
    }
    const { windowStart, windowEnd } = metricWindow(now);
    const cohort = { ...where, createdAt: { gte: windowStart, lt: windowEnd } };
    const [requests, closed] = await db.$transaction([
        db.proposal.count({ where: cohort }),
        db.proposal.count({ where: { ...cohort, dateEvents: { some: { type: { in: closingDateTypes }, createdAt: { lt: windowEnd } } } } }),
    ]);
    return profileMetrics({ requests, closed, minSample, isNew: Boolean(createdAt && createdAt >= windowStart) }, now);
}

export async function venueDiscoveryDetail(db: PrismaClient, id: string, sellerAccountId: string) {
    const venue = await db.venue.findFirst({
        where: { id, sellerRecruitment: { is: { acceptingApplications: true } } },
        select: { ...venueCard, createdAt: true,
            sellerRecruitment: { select: { shareMetrics: true, rentalRange: true, eventTypes: true } },
            images: { where: { isShowOnProposal: true }, select: { imageUrl: true },
                orderBy: [{ position: "asc" }, { id: "asc" }], take: 4 },
        },
    });
    if (!venue?.sellerRecruitment) throw sellerResourceMissing();
    const { sellerRecruitment, createdAt, images, ...profile } = venue;
    const metrics = await discoveryMetrics(db, { venueId: id }, sellerRecruitment.shareMetrics, createdAt);
    const [stillPublished, partnership] = await Promise.all([
        db.venueSellerRecruitment.findUnique({ where: { venueId: id }, select: { acceptingApplications: true, shareMetrics: true, rentalRange: true, eventTypes: true } }),
        db.partnership.findFirst({ where: { venueId: id, sellerAccountId, ...activeSellerPartnership }, select: { id: true } }),
    ]);
    if (!stillPublished?.acceptingApplications) throw sellerResourceMissing();
    return { ...profile, photos: images.map(({ imageUrl }) => imageUrl).filter((url) => /^https:\/\//i.test(url)),
        rentalRange: stillPublished.rentalRange, eventTypes: stillPublished.eventTypes, hasActivePartnership: Boolean(partnership),
        metrics: stillPublished.shareMetrics ? metrics : profileMetrics({ requests: 0, closed: 0, minSample: 0 }, metrics.asOf) };
}

export async function sellerDiscoveryDetail(db: PrismaClient, id: string) {
    const account = await db.sellerAccount.findFirst({
        where: { id, suspendedAt: null, profile: { is: { discoverable: true } } },
        select: { ...accountCard, profile: true },
    });
    if (!account?.profile) throw sellerResourceMissing();
    const partnerships = { sellerAccountId: id, sellerManaged: true };
    const allowed = { ...partnerships, venue: { sellerRecruitment: { is: { shareSellerMetrics: true } } } };
    const [totalSpaces, authorizedSpaces] = account.profile.shareMetrics ? await db.$transaction([
        db.partnership.count({ where: partnerships }), db.partnership.count({ where: allowed }),
    ]) : [0, 0];
    const where: Prisma.ProposalWhereInput = { referral: { is: { partnership: allowed } } };
    const coverage = totalSpaces === 0 || authorizedSpaces > 0;
    const metrics = await discoveryMetrics(db, where, account.profile.shareMetrics && coverage, account.createdAt);
    const profile = await db.sellerDiscoveryProfile.findFirst({
        where: { sellerAccountId: id, discoverable: true, account: { suspendedAt: null } },
        select: { city: true, state: true, eventTypes: true, shareMetrics: true, account: { select: { displayName: true } } },
    });
    if (!profile) throw sellerResourceMissing();
    const { account: { displayName }, shareMetrics, ...publicProfile } = profile;
    return { id, displayName, ...publicProfile,
        metrics: shareMetrics ? metrics : profileMetrics({ requests: 0, closed: 0, minSample: 0 }, metrics.asOf) };
}
