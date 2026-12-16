import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, SellerIncentiveVersion } from "@prisma/client";
import { z } from "zod";
import { civilDayNumber, localDateParts, shiftCivilDay } from "../../functions/local-date";
import { activeSellerPartnership, SellerMarketError, sellerResourceMissing } from "./seller-account";
import { recordSellerNotice } from "./seller-notice";

type Db = Prisma.TransactionClient;
const DAY = 86_400_000;
const id = z.string().uuid();
const rate = z.number().int().min(0).max(10000);
const civilDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => {
    const parsed = new Date(day);
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === day;
});

export const sellerCategoryRateBody = z.object({ rateBps: rate.nullable() }).strict();
export const sellerIncentiveBody = z.object({
    name: z.string().trim().min(1).max(120),
    rentalCategoryId: id,
    partnershipId: id.nullable(),
    rateBps: rate,
    eventFrom: civilDate.nullable(),
    eventThrough: civilDate.nullable(),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7),
    confirmThrough: civilDate.nullable(),
}).strict().refine((draft) => {
    if (draft.eventFrom === null || draft.eventThrough === null) {
        return draft.eventFrom === null && draft.eventThrough === null;
    }
    return draft.eventFrom <= draft.eventThrough;
}, { path: ["eventThrough"], message: "Informe um intervalo válido para o evento." });

type Draft = z.infer<typeof sellerIncentiveBody>;
type Scope = { venueId: string; partnershipId: string };
type Period = { startDate: Date; endDate: Date };
type DateFilters = Pick<SellerIncentiveVersion, "eventFrom" | "eventThrough" | "weekdays" | "confirmThrough">;

export type SellerRateDecision = {
    rateBps: number;
    rateOrigin: "GENERAL" | "CATEGORY" | "INCENTIVE";
    rentalCategoryId: string | null;
    incentiveVersionId?: string;
    incentiveAcceptanceId?: string;
};

function conflict(message: string) {
    return new SellerMarketError(409, "INCENTIVE_CONFLICT", message);
}

function confirmationDay(now: Date): string {
    return new Date(civilDayNumber(localDateParts(now)) * DAY).toISOString().slice(0, 10);
}

function inDeadline(offer: DateFilters, now: Date): boolean {
    return !offer.confirmThrough || confirmationDay(now) <= offer.confirmThrough;
}

export function matchesSellerIncentiveDates(offer: DateFilters, period: Period, now: Date): boolean {
    if (!inDeadline(offer, now) || !(period.startDate < period.endDate)) return false;
    // Agenda dates encode civil clock components in UTC. End is exclusive.
    const first = Math.floor(+period.startDate / DAY);
    const last = Math.floor((+period.endDate - 1) / DAY);
    if (offer.eventFrom && first < Date.parse(offer.eventFrom) / DAY) return false;
    if (offer.eventThrough && last > Date.parse(offer.eventThrough) / DAY) return false;
    if (!offer.weekdays) return true;
    const weekdays = new Set(offer.weekdays.split(",").map(Number));
    for (let day = first; day <= Math.min(last, first + 6); day++) {
        if (!weekdays.has(new Date(day * DAY).getUTCDay())) return false;
    }
    return true;
}

export function effectiveSellerRate(general: number, category: number | undefined): number {
    return Math.max(general, category ?? general);
}

export type ActiveSellerIncentive = {
    id: string;
    name: string;
    rentalCategoryId: string;
    categoryName: string;
    rateBps: number;
    eventFrom: string | null;
    eventThrough: string | null;
    weekdays: string;
    confirmThrough: string | null;
    acceptedAt: Date;
    nextLimitOn: string | null;
};

type AcceptedIncentive = {
    acceptedAt: Date;
    version: DateFilters & {
        id: string;
        name: string;
        rentalCategoryId: string;
        rateBps: number;
        publishedAt: Date;
        retiredAt: Date | null;
    };
};

function isoDate(parts: { year: number; month: number; day: number }): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${String(parts.year).padStart(4, "0")}-${pad(parts.month)}-${pad(parts.day)}`;
}

function addIsoDays(iso: string, delta: number): string {
    const [year, month, day] = iso.split("-").map(Number);
    return isoDate(shiftCivilDay(year, month, day, delta));
}

function isoWeekday(iso: string): number {
    const [year, month, day] = iso.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function sellerIncentiveNextLimit(confirmThrough: string | null, eventThrough: string | null): string | null {
    if (confirmThrough && eventThrough) return confirmThrough <= eventThrough ? confirmThrough : eventThrough;
    return confirmThrough ?? eventThrough;
}

function hasEligibleEventDay(offer: DateFilters, asOf: string): boolean {
    const start = offer.eventFrom && offer.eventFrom > asOf ? offer.eventFrom : asOf;
    if (offer.eventThrough && start > offer.eventThrough) return false;
    const allowed = offer.weekdays ? new Set(offer.weekdays.split(",").filter(Boolean).map(Number)) : null;
    if (!allowed || allowed.size === 0) return true;
    for (let offset = 0; offset < 7; offset += 1) {
        const day = addIsoDays(start, offset);
        if (offer.eventThrough && day > offer.eventThrough) return false;
        if (allowed.has(isoWeekday(day))) return true;
    }
    return false;
}

export function projectActiveSellerIncentives(
    now: Date,
    generalRateBps: number,
    categories: { id: string; name: string; archivedAt: Date | null }[],
    rates: { rentalCategoryId: string; rateBps: number }[],
    acceptances: AcceptedIncentive[],
): ActiveSellerIncentive[] {
    const asOf = confirmationDay(now);
    const activeCategories = new Map(categories.filter((category) => !category.archivedAt).map((category) => [category.id, category.name]));
    const categoryRate = new Map(rates.map((row) => [row.rentalCategoryId, row.rateBps]));
    return acceptances.flatMap((acceptance) => {
        const { version } = acceptance;
        const categoryName = activeCategories.get(version.rentalCategoryId);
        const standard = effectiveSellerRate(generalRateBps, categoryRate.get(version.rentalCategoryId));
        if (!categoryName || version.publishedAt > now || acceptance.acceptedAt > now) return [];
        if ((version.retiredAt && version.retiredAt <= now) || !inDeadline(version, now)) return [];
        if (version.rateBps <= standard || !hasEligibleEventDay(version, asOf)) return [];
        return [{
            id: version.id, name: version.name, rentalCategoryId: version.rentalCategoryId, categoryName,
            rateBps: version.rateBps, eventFrom: version.eventFrom, eventThrough: version.eventThrough,
            weekdays: version.weekdays, confirmThrough: version.confirmThrough, acceptedAt: acceptance.acceptedAt,
            nextLimitOn: sellerIncentiveNextLimit(version.confirmThrough, version.eventThrough),
        }];
    }).sort((left, right) => {
        if (left.nextLimitOn !== right.nextLimitOn) {
            if (!left.nextLimitOn) return 1;
            if (!right.nextLimitOn) return -1;
            return left.nextLimitOn < right.nextLimitOn ? -1 : 1;
        }
        const accepted = right.acceptedAt.getTime() - left.acceptedAt.getTime();
        if (accepted !== 0) return accepted;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
}

function sellerScope(scope: Scope) {
    return { id: scope.partnershipId, venueId: scope.venueId, sellerManaged: true };
}

async function lockVenue(db: Db, venueId: string) {
    await db.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
}

async function lockSeller(db: Db, scope: Scope) {
    await db.$queryRaw`SELECT id FROM partnership WHERE id = ${scope.partnershipId} AND venueId = ${scope.venueId} FOR UPDATE`;
}

function activeCategories(db: Db, venueId: string) {
    return db.venueRentalCategory.findMany({
        where: { venueId, archivedAt: null },
        select: { id: true, name: true, publicEnabled: true },
        orderBy: { name: "asc" },
    });
}

export function publicCategoriesAreChoosable(categories: { publicEnabled: boolean }[]) {
    return categories.filter((category) => category.publicEnabled).length >= 2;
}

export async function sellerCommissionSettings(db: Db, venueId: string, partnershipId?: string) {
    const categories = await activeCategories(db, venueId);
    if (!partnershipId) {
        const [offers, sellers] = await Promise.all([
            db.sellerIncentiveVersion.findMany({ where: { venueId, retiredAt: null }, orderBy: { publishedAt: "desc" } }),
            db.partnership.findMany({
                where: { venueId, sellerManaged: true, enabled: true, revokedAt: null },
                select: { id: true, sellerName: true },
                orderBy: { sellerName: "asc" },
            }),
        ]);
        return { categories, offers, sellers, publicCategoriesEnabled: publicCategoriesAreChoosable(categories) };
    }
    const seller = await db.partnership.findFirst({ where: sellerScope({ venueId, partnershipId }), select: { rateBps: true } });
    if (!seller) throw sellerResourceMissing();
    const rates = await db.sellerCategoryRate.findMany({
        where: { partnershipId, rentalCategoryId: { in: categories.map(({ id }) => id) } },
        select: { rentalCategoryId: true, rateBps: true },
    });
    return { categories, rates, generalRateBps: seller.rateBps };
}

export async function setSellerCategoryRate(db: PrismaClient, scope: Scope, rentalCategoryId: string, rateBps: number | null) {
    return db.$transaction(async (tx) => {
        await lockVenue(tx, scope.venueId);
        await lockSeller(tx, scope);
        const seller = await tx.partnership.findFirst({ where: sellerScope(scope), select: { id: true } });
        const category = await tx.venueRentalCategory.findFirst({
            where: { id: rentalCategoryId, venueId: scope.venueId, archivedAt: null }, select: { id: true },
        });
        if (!seller || !category) throw sellerResourceMissing();
        const key = { partnershipId: scope.partnershipId, rentalCategoryId };
        if (rateBps === null) {
            await tx.sellerCategoryRate.deleteMany({ where: key });
            return;
        }
        await tx.sellerCategoryRate.upsert({
            where: { partnershipId_rentalCategoryId: key }, create: { ...key, rateBps }, update: { rateBps },
        });
    });
}

export async function publishSellerIncentive(db: PrismaClient, venueId: string, draft: Draft, replacesId?: string) {
    return db.$transaction(async (tx) => {
        await lockVenue(tx, venueId);
        const category = await tx.venueRentalCategory.findFirst({
            where: { id: draft.rentalCategoryId, venueId, archivedAt: null }, select: { id: true },
        });
        if (!category) throw sellerResourceMissing();
        if (draft.partnershipId) {
            const seller = await tx.partnership.findFirst({
                where: { id: draft.partnershipId, venueId, ...activeSellerPartnership },
                select: { id: true },
            });
            if (!seller) throw sellerResourceMissing();
        }
        const previous = replacesId ? await tx.sellerIncentiveVersion.findFirst({ where: { id: replacesId, venueId } }) : null;
        if (replacesId && !previous) throw sellerResourceMissing();
        const now = new Date();
        const terms = { ...draft, weekdays: [...new Set(draft.weekdays)].sort().join(",") };
        if (!inDeadline(terms, now)) throw conflict("A data-limite para confirmar já passou.");
        if (previous) {
            if (previous.retiredAt) throw conflict("Esta oferta já foi substituída ou encerrada.");
            if (Object.entries(terms).every(([field, value]) => previous[field as keyof typeof terms] === value)) return previous;
            await tx.sellerIncentiveVersion.update({ where: { id: previous.id }, data: { retiredAt: now } });
        }
        const created = await tx.sellerIncentiveVersion.create({
            data: {
                ...terms, venueId,
                offerId: previous?.offerId ?? randomUUID(), revision: (previous?.revision ?? 0) + 1, publishedAt: now,
            },
        });
        await notifyIncentiveAudience(tx, venueId, created);
        return created;
    });
}

async function notifyIncentiveAudience(tx: Db, venueId: string, version: SellerIncentiveVersion) {
    if (!inDeadline(version, new Date())) return;
    const sellers = await tx.partnership.findMany({
        where: {
            venueId, ...activeSellerPartnership, rateBps: { not: null }, sellerAccount: { suspendedAt: null },
            ...(version.partnershipId ? { id: version.partnershipId } : {}),
        },
        select: { id: true, rateBps: true },
    });
    if (!sellers.length) return;
    const rates = await tx.sellerCategoryRate.findMany({
        where: { rentalCategoryId: version.rentalCategoryId, partnershipId: { in: sellers.map(({ id }) => id) } },
        select: { partnershipId: true, rateBps: true },
    });
    const categoryRate = new Map(rates.map((row) => [row.partnershipId, row.rateBps]));
    for (const seller of sellers) {
        if (seller.rateBps === null || version.rateBps <= effectiveSellerRate(seller.rateBps, categoryRate.get(seller.id))) continue;
        const recorded = await recordSellerNotice(tx, {
            partnershipId: seller.id, venueId, kind: "INCENTIVE_OFFER", sourceKey: `incentive:${version.id}`,
        });
        if (recorded === "skipped") throw new Error("Não foi possível gravar o aviso da oferta.");
    }
}

export async function retireSellerIncentive(db: PrismaClient, venueId: string, versionId: string) {
    return db.$transaction(async (tx) => {
        await lockVenue(tx, venueId);
        const offer = await tx.sellerIncentiveVersion.findFirst({ where: { id: versionId, venueId }, select: { retiredAt: true } });
        if (!offer) throw sellerResourceMissing();
        if (!offer.retiredAt) {
            await tx.sellerIncentiveVersion.update({ where: { id: versionId }, data: { retiredAt: new Date() } });
        }
    });
}

function activeSeller(db: Db, scope: Scope, sellerAccountId: string) {
    return db.partnership.findFirst({
        where: { ...sellerScope(scope), ...activeSellerPartnership, sellerAccountId, sellerAccount: { suspendedAt: null } },
        select: { rateBps: true },
    });
}

export async function listSellerIncentives(db: Db, scope: Scope, sellerAccountId: string) {
    const seller = await activeSeller(db, scope, sellerAccountId);
    if (!seller || seller.rateBps === null) throw sellerResourceMissing();
    const generalRateBps = seller.rateBps;
    const [categories, rates, versions, history] = await Promise.all([
        db.venueRentalCategory.findMany({
            where: { venueId: scope.venueId }, select: { id: true, name: true, archivedAt: true }, orderBy: { name: "asc" },
        }),
        db.sellerCategoryRate.findMany({ where: { partnershipId: scope.partnershipId } }),
        db.sellerIncentiveVersion.findMany({
            where: { venueId: scope.venueId, retiredAt: null, OR: [{ partnershipId: null }, { partnershipId: scope.partnershipId }] },
            orderBy: { publishedAt: "desc" },
        }),
        db.sellerIncentiveAcceptance.findMany({
            where: {
                partnershipId: scope.partnershipId,
                version: { venueId: scope.venueId, OR: [{ partnershipId: null }, { partnershipId: scope.partnershipId }] },
            },
            include: { version: true }, orderBy: { acceptedAt: "desc" },
        }),
    ]);
    const now = new Date();
    const activeAccepted = projectActiveSellerIncentives(now, generalRateBps, categories, rates, history);
    const acceptedAt = new Map(history.map((entry) => [entry.versionId, entry.acceptedAt]));
    const standards = categories.filter(({ archivedAt }) => !archivedAt).map(({ id, name }) => ({
        id, name, rateBps: effectiveSellerRate(generalRateBps, rates.find((row) => row.rentalCategoryId === id)?.rateBps),
    }));
    const offers = versions.flatMap((offer) => {
        const standard = standards.find(({ id }) => id === offer.rentalCategoryId);
        if (!standard || !inDeadline(offer, now) || offer.rateBps <= standard.rateBps) return [];
        return [{ ...offer, categoryName: standard.name, standardRateBps: standard.rateBps, acceptedAt: acceptedAt.get(offer.id) ?? null }];
    });
    return {
        generalRateBps, standards, offers, asOf: confirmationDay(now), activeAccepted,
        history: history.map(({ version, acceptedAt: date }) => ({
            ...version, acceptedAt: date, categoryName: categories.find(({ id }) => id === version.rentalCategoryId)?.name,
        })),
    };
}

export async function acceptSellerIncentive(db: PrismaClient, scope: Scope, sellerAccountId: string, versionId: string) {
    return db.$transaction(async (tx) => {
        await lockVenue(tx, scope.venueId);
        await lockSeller(tx, scope);
        const seller = await activeSeller(tx, scope, sellerAccountId);
        if (!seller || seller.rateBps === null) throw sellerResourceMissing();
        const offer = await tx.sellerIncentiveVersion.findFirst({
            where: { id: versionId, venueId: scope.venueId, OR: [{ partnershipId: null }, { partnershipId: scope.partnershipId }] },
        });
        if (!offer) throw sellerResourceMissing();
        const key = { partnershipId: scope.partnershipId, versionId };
        const existing = await tx.sellerIncentiveAcceptance.findUnique({ where: { partnershipId_versionId: key } });
        if (existing) return existing;
        const now = new Date();
        if (offer.retiredAt || !inDeadline(offer, now)) throw conflict("Esta oferta não está disponível.");
        const category = await tx.venueRentalCategory.findFirst({
            where: { id: offer.rentalCategoryId, venueId: scope.venueId, archivedAt: null }, select: { id: true },
        });
        if (!category) throw conflict("A categoria desta oferta foi arquivada.");
        const specific = await categoryRate(tx, scope.partnershipId, offer.rentalCategoryId);
        if (offer.rateBps <= effectiveSellerRate(seller.rateBps, specific)) {
            throw conflict("Esta oferta já não supera sua comissão padrão.");
        }
        return tx.sellerIncentiveAcceptance.create({ data: { ...key, acceptedAt: now } });
    });
}

async function categoryRate(db: Db, partnershipId: string, rentalCategoryId: string) {
    const row = await db.sellerCategoryRate.findUnique({
        where: { partnershipId_rentalCategoryId: { partnershipId, rentalCategoryId } }, select: { rateBps: true },
    });
    return row?.rateBps;
}

export async function resolveSellerIncentiveRate(
    db: Db, scope: Scope, recordedRateBps: number, rentalCategoryId: string | null, period: Period, now: Date,
): Promise<SellerRateDecision> {
    const rates = await loadSellerIncentiveRates(db, scope, rentalCategoryId ? [rentalCategoryId] : [], now);
    return rates(recordedRateBps, rentalCategoryId, period);
}

export async function loadSellerIncentiveRates(db: Db, scope: Scope, categoryIds: string[], now: Date) {
    const [seller, categories, rates, acceptances] = await Promise.all([
        db.partnership.findFirst({ where: sellerScope(scope), select: { rateBps: true } }),
        db.venueRentalCategory.findMany({
            where: { id: { in: categoryIds }, venueId: scope.venueId }, select: { id: true },
        }),
        db.sellerCategoryRate.findMany({
            where: { partnershipId: scope.partnershipId, rentalCategoryId: { in: categoryIds } },
            select: { rentalCategoryId: true, rateBps: true },
        }),
        db.sellerIncentiveAcceptance.findMany({
            where: {
                partnershipId: scope.partnershipId, acceptedAt: { lte: now },
                version: {
                    venueId: scope.venueId, rentalCategoryId: { in: categoryIds }, publishedAt: { lte: now },
                    AND: [
                        { OR: [{ retiredAt: null }, { retiredAt: { gt: now } }] },
                        { OR: [{ partnershipId: null }, { partnershipId: scope.partnershipId }] },
                    ],
                },
            },
            include: { version: true },
            orderBy: [{ acceptedAt: "asc" }, { versionId: "asc" }],
        }),
    ]);
    const valid = new Set(categories.map(({ id }) => id));
    const specific = new Map(rates.map((row) => [row.rentalCategoryId, row.rateBps]));
    const byCategory = new Map<string, typeof acceptances>();
    for (const acceptance of acceptances) {
        const categoryId = acceptance.version.rentalCategoryId;
        const group = byCategory.get(categoryId);
        if (group) group.push(acceptance);
        else byCategory.set(categoryId, [acceptance]);
    }
    return (recordedRateBps: number, rentalCategoryId: string | null, period: Period): SellerRateDecision => {
        const general = seller?.rateBps ?? recordedRateBps;
        if (!rentalCategoryId || !valid.has(rentalCategoryId)) {
            return { rateBps: general, rateOrigin: "GENERAL", rentalCategoryId: null };
        }
        const rateBps = effectiveSellerRate(general, specific.get(rentalCategoryId));
        const bestOffer = byCategory.get(rentalCategoryId)?.reduce<(typeof acceptances)[number] | undefined>((best, acceptance) => {
            if (acceptance.version.rateBps <= (best?.version.rateBps ?? rateBps)) return best;
            return matchesSellerIncentiveDates(acceptance.version, period, now) ? acceptance : best;
        }, undefined);
        if (!bestOffer) return { rateBps, rateOrigin: rateBps > general ? "CATEGORY" : "GENERAL", rentalCategoryId };
        return {
            rateBps: bestOffer.version.rateBps, rateOrigin: "INCENTIVE", rentalCategoryId,
            incentiveVersionId: bestOffer.versionId, incentiveAcceptanceId: bestOffer.id,
        };
    };
}
