import { Prisma, ProposalType, RentalPricingUnit, Venue, VenueRentalCategory } from "@prisma/client";
import { z } from "zod";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import prisma from "../../services/prisma-client";
import { dayMonthSchema } from "../../zod/minimumPricePeriod/day-month-schema";

export const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const validFeeDays = new Set([...WEEKDAY_NAMES, "all"]);
const cents = z.number().int().min(0).max(2_147_483_647);
const weekdays = z.array(z.number().int().min(0).max(6)).min(1).max(7)
    .transform((values) => [...new Set(values)].sort());

const ruleSchema = z.object({
    kind: z.enum(["SURCHARGE", "DISCOUNT", "MINIMUM"]),
    title: z.string().trim().min(1).max(120),
    amount: cents.positive(),
    startDay: dayMonthSchema.nullable(),
    endDay: dayMonthSchema.nullable(),
    affectedDays: z.string().nullable(),
}).superRefine((rule, ctx) => {
    if (Boolean(rule.startDay) !== Boolean(rule.endDay) ||
        (rule.kind === "MINIMUM" && (!rule.startDay || rule.affectedDays))) {
        ctx.addIssue({ code: "custom", message: "Informe um período válido para a regra." });
    }
    if (rule.affectedDays?.split(",").some((day) => !validFeeDays.has(day)) ||
        (rule.kind === "DISCOUNT" && rule.amount > 100)) {
        ctx.addIssue({ code: "custom", message: "Confira os dias e o percentual da regra." });
    }
});

const categoryFields = z.object({
    name: z.string().trim().min(1).max(80),
    proposalType: z.nativeEnum(ProposalType).refine((value) => value !== "BARTER", "Permuta usa o fluxo próprio."),
    unit: z.nativeEnum(RentalPricingUnit),
    stay: z.boolean(),
    rateCents: cents,
    minimumCents: cents.nullable(),
    minimumMinutes: z.number().int().min(1).max(1440).nullable(),
    weekdays,
});
export const createRentalCategory = categoryFields.extend({
    useCurrentPricing: z.boolean().optional(),
    copyFromId: z.string().uuid().optional(),
});
export const patchRentalCategory = categoryFields.partial().extend({
    version: z.number().int().positive(),
    rules: z.array(ruleSchema).max(100).optional(),
    archive: z.literal(true).optional(),
    publicEnabled: z.boolean().optional(),
});
export const rentalPublicSetting = z.object({ enabled: z.boolean() });
type Rule = z.infer<typeof ruleSchema>;
type Db = Prisma.TransactionClient;

export const pricingRateField = {
    PER_PERSON: "pricePerPerson",
    PER_DAY: "pricePerDay",
    PER_PERSON_DAY: "pricePerPersonDay",
    PER_PERSON_HOUR: "pricePerPersonHour",
} as const;

function legacyRate(venue: Venue) {
    return venue.pricingModel === "TIERED" ? 0 : Math.round((venue[pricingRateField[venue.pricingModel]] ?? 0) * 100);
}

const pricingPatchKeys = ["unit", "stay", "proposalType", "rateCents", "minimumMinutes"] as const;

export function categoryPatchChangesPricing(fields: object, weekdays?: readonly number[]) {
    const record = fields as Record<string, unknown>;
    return weekdays !== undefined || pricingPatchKeys.some((key) => record[key] !== undefined);
}

function validateCategory(category: Pick<VenueRentalCategory, "unit" | "stay" | "proposalType" | "rateCents" | "minimumMinutes">, linked: boolean) {
    if (linked) return;
    if (category.rateCents <= 0 || category.unit === "TIERED") {
        throw new HttpBadRequestError("Informe uma tarifa válida para a categoria.");
    }
    if ((category.stay && category.unit === "PER_HOUR") || (category.proposalType === "OVERNIGHT") !== category.stay) {
        throw new HttpBadRequestError("Confira o tipo de proposta, o formato de agenda e a unidade.");
    }
    if (category.minimumMinutes !== null && category.unit !== "PER_HOUR") {
        throw new HttpBadRequestError("Duração mínima em minutos é uma regra de cobrança por hora.");
    }
}

export function rentalChoice(category: VenueRentalCategory, venue: Pick<Venue, "legacyRentalCategoryId" | "pricingModel" | "hasOvernightStay">) {
    const usesCurrentPricing = venue.legacyRentalCategoryId === category.id;
    return {
        id: category.id, name: category.name, proposalType: category.proposalType,
        unit: usesCurrentPricing ? venue.pricingModel : category.unit,
        stay: usesCurrentPricing ? venue.hasOvernightStay : category.stay,
        weekdays: category.weekdays.split(",").map(Number),
        publicEnabled: category.publicEnabled,
    };
}

async function pricingRules(db: Db, venueId: string, rentalCategoryId: string | null) {
    const where = { venueId, rentalCategoryId };
    const [fees, minimums] = await Promise.all([
        db.seasonalFee.findMany({ where, orderBy: { id: "asc" } }),
        db.minimumPricePeriod.findMany({ where, orderBy: { createdAt: "asc" } }),
    ]);
    return { fees, minimums };
}

async function manageCategory(db: Db, venue: Venue, category: VenueRentalCategory) {
    const usesCurrentPricing = venue.legacyRentalCategoryId === category.id;
    const { fees, minimums } = await pricingRules(db, venue.id, usesCurrentPricing ? null : category.id);
    const rules: Rule[] = [
        ...fees.map((fee) => ({
            kind: fee.type, title: fee.title, amount: fee.fee,
            startDay: fee.startDay, endDay: fee.endDay, affectedDays: fee.affectedDays,
        })),
        ...minimums.map((period) => ({
            kind: "MINIMUM" as const, title: period.title, amount: Math.round(period.price * 100),
            startDay: period.startDay, endDay: period.endDay, affectedDays: null,
        })),
    ];
    return {
        ...rentalChoice(category, venue), version: category.version, archivedAt: category.archivedAt, usesCurrentPricing,
        rateCents: usesCurrentPricing ? legacyRate(venue) : category.rateCents,
        minimumCents: usesCurrentPricing ? Math.round((venue.minimumPrice ?? 0) * 100) : category.minimumCents,
        minimumMinutes: category.minimumMinutes, rules,
    };
}

async function createRules(db: Db, venueId: string, rentalCategoryId: string | null, rules: Rule[]) {
    const fees = rules.flatMap(({ kind, title, amount, startDay, endDay, affectedDays }) => kind === "MINIMUM" ? [] : [{
        venueId, rentalCategoryId, type: kind, title, fee: amount,
        startDay, endDay, affectedDays: affectedDays || (!startDay ? "all" : null),
    }]);
    const minimums = rules.flatMap(({ kind, title, amount, startDay, endDay }) => kind === "MINIMUM" ? [{
        venueId, rentalCategoryId, title, startDay: startDay!, endDay: endDay!, price: amount / 100,
    }] : []);
    if (fees.length) await db.seasonalFee.createMany({ data: fees });
    if (minimums.length) await db.minimumPricePeriod.createMany({ data: minimums });
}

function conflict(message: string) {
    const error = new HttpConflictError(message);
    error.message = message;
    return error;
}

export async function listRentalCategories(venue: Venue) {
    const categories = await prisma.venueRentalCategory.findMany({ where: { venueId: venue.id }, orderBy: { createdAt: "asc" } });
    return {
        publicEnabled: venue.rentalCategoriesPublicEnabled,
        currentPricing: { unit: venue.pricingModel, stay: venue.hasOvernightStay, rateCents: legacyRate(venue) },
        categories: await Promise.all(categories.map((category) => manageCategory(prisma, venue, category))),
    };
}

export function inheritedCategoryPublicEnabled(venueEnabled: boolean, archivedAt: Date | null) {
    return venueEnabled && archivedAt === null;
}

export function visiblePublicChoices<T extends { publicEnabled: boolean; usesCurrentPricing?: boolean }>(choices: T[]) {
    return choices.flatMap(({ usesCurrentPricing, publicEnabled, ...category }) => publicEnabled ? [category] : []);
}

export async function rentalChoices(venue: Pick<Venue, "id" | "legacyRentalCategoryId" | "pricingModel" | "hasOvernightStay">) {
    const categories = await prisma.venueRentalCategory.findMany({
        where: { venueId: venue.id, archivedAt: null }, orderBy: { createdAt: "asc" },
    });
    return categories.map((category) => ({
        ...rentalChoice(category, venue), usesCurrentPricing: category.id === venue.legacyRentalCategoryId,
    }));
}

export async function addRentalCategory(venueId: string, input: z.infer<typeof createRentalCategory>, initialKey?: string) {
    return prisma.$transaction(async (db) => {
        await db.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
        const venue = await db.venue.findUniqueOrThrow({ where: { id: venueId } });
        const { useCurrentPricing, copyFromId, weekdays: days, ...fields } = input;
        if (initialKey && (await db.venueRentalCategory.findUnique({ where: { initialKey } }) || venue.legacyRentalCategoryId)) return null;
        if (useCurrentPricing && venue.legacyRentalCategoryId) throw conflict("O preço atual já está vinculado a uma categoria.");
        if (useCurrentPricing && copyFromId) throw new HttpBadRequestError("A categoria vinculada já usa as regras do preço atual.");
        if (await db.venueRentalCategory.findFirst({ where: { venueId, name: fields.name } })) throw conflict("Esse nome já existe no espaço.");
        validateCategory(fields, Boolean(useCurrentPricing));
        const data = { ...fields, weekdays: days.join(","), venueId, initialKey };
        const category = await db.venueRentalCategory.create({ data });
        if (copyFromId) {
            const source = await db.venueRentalCategory.findFirst({ where: { id: copyFromId, venueId, archivedAt: null } });
            if (!source) throw new HttpResourceNotFoundError("Categoria de origem");
            const sourceData = await manageCategory(db, venue, source);
            await createRules(db, venueId, category.id, sourceData.rules);
            const updated = await db.venueRentalCategory.update({
                where: { id: category.id }, data: { minimumCents: sourceData.minimumCents },
            });
            return manageCategory(db, venue, updated);
        }
        const updatedVenue = useCurrentPricing
            ? await db.venue.update({ where: { id: venueId }, data: { legacyRentalCategoryId: category.id } })
            : venue;
        return manageCategory(db, updatedVenue, category);
    });
}

export async function editRentalCategory(venueId: string, id: string, input: z.infer<typeof patchRentalCategory>) {
    return prisma.$transaction(async (db) => {
        await db.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
        let venue = await db.venue.findUniqueOrThrow({ where: { id: venueId } });
        const current = await db.venueRentalCategory.findFirst({ where: { id, venueId, archivedAt: null } });
        if (!current) throw new HttpResourceNotFoundError("Categoria");
        const { version, rules, weekdays: days, archive, ...fields } = input;
        if (current.version !== version) throw conflict("A categoria foi alterada. Atualize a tela e revise suas mudanças.");
        if (fields.name && await db.venueRentalCategory.findFirst({ where: { venueId, name: fields.name, id: { not: id } } })) {
            throw conflict("Esse nome já existe no espaço.");
        }
        const linked = venue.legacyRentalCategoryId === id;
        if (categoryPatchChangesPricing(fields, days)) validateCategory({ ...current, ...fields }, linked);
        if (linked && (fields.unit !== undefined && fields.unit !== venue.pricingModel || fields.stay !== undefined && fields.stay !== venue.hasOvernightStay)) {
            throw new HttpBadRequestError("Altere a modalidade do preço atual nas configurações do espaço.");
        }
        const category = await db.venueRentalCategory.update({
            where: { id, version },
            data: { ...fields, weekdays: days?.join(","), archivedAt: archive ? new Date() : undefined, version: { increment: 1 } },
        });
        if (linked && archive) {
            venue = await db.venue.update({ where: { id: venueId }, data: { legacyRentalCategoryId: null } });
        } else if (linked && (fields.rateCents !== undefined || fields.minimumCents !== undefined)) {
            const field = venue.pricingModel === "TIERED" ? undefined : pricingRateField[venue.pricingModel];
            venue = await db.venue.update({
                where: { id: venueId },
                data: {
                    ...(field && fields.rateCents !== undefined ? { [field]: fields.rateCents / 100 } : {}),
                    minimumPrice: fields.minimumCents === undefined ? undefined : (fields.minimumCents ?? 0) / 100,
                },
            });
        }
        if (rules && !archive) {
            const rentalCategoryId = linked ? null : id;
            const where = { venueId, rentalCategoryId };
            await db.seasonalFee.deleteMany({ where });
            await db.minimumPricePeriod.deleteMany({ where });
            await createRules(db, venueId, rentalCategoryId, rules);
        }
        return manageCategory(db, venue, category);
    });
}

export async function setPublicRentalCategories(venueId: string, enabled: boolean) {
    await prisma.venue.update({ where: { id: venueId }, data: { rentalCategoriesPublicEnabled: enabled } });
}
