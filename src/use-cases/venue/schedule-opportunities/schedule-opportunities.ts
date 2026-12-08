import { createHmac, timingSafeEqual } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { HttpTokenError } from "../../../errors/errors-type/http-token-error";
import { wallClockNow } from "../../../functions/report-visit-study";
import { parseDateOnlyWallClock } from "../../../functions/wall-clock-datetime";
import { PrismaUserVenuePermissionRepository } from "../../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { listRankedOpportunities, type RankedRow } from "../../../repositories/in-prisma/schedule-opportunity-in-prisma-repository";

export const OPPORTUNITY_PAGE_SIZE = 5;
const CURSOR_TTL = 600_000;
const DAY = 86_400_000;
const requiredPermissions = ["VIEW_VENUE_CALENDAR", "VIEW_VENUE_PROPOSALS", "VIEW_PROPOSAL_INFO"];

export const scheduleOpportunityParams = z.object({
    venueId: z.string().uuid(),
    date: z.string().regex(/^(20\d{2}|2100)-\d{2}-\d{2}$/).refine((value) => {
        try { return parseDateOnlyWallClock(value).toISOString().slice(0, 10) === value; }
        catch { return false; }
    }, "Data inválida."),
    mode: z.enum(["exact", "nearby"]).default("exact"),
    cursor: z.string().max(1024).optional(),
});

type Params = z.infer<typeof scheduleOpportunityParams>;
const cursorSchema = z.object({
    version: z.literal(1),
    userId: z.string(),
    venueId: z.string(),
    date: z.string(),
    mode: z.enum(["exact", "nearby"]),
    asOf: z.number().int(),
    reviewPriority: z.number().int().min(0).max(1),
    score: z.number().int().min(0).max(100),
    distance: z.number().int().min(0).max(7),
    createdAt: z.string().datetime(),
    proposalId: z.string().min(1),
});
type Cursor = z.infer<typeof cursorSchema>;

export class ScheduleOpportunityCursorExpired extends Error {}

function signCursor(body: string, secret: string) {
    return createHmac("sha256", secret).update("schedule-opportunity:").update(body).digest();
}

export function encodeScheduleOpportunityCursor(cursor: Cursor, secret: string) {
    const body = Buffer.from(JSON.stringify(cursor)).toString("base64url");
    return body + "." + signCursor(body, secret).toString("base64url");
}

export function decodeScheduleOpportunityCursor(
    token: string, scope: Pick<Cursor, "userId" | "venueId" | "date" | "mode">, now: number, secret: string,
): Cursor {
    const invalid = () => new HttpBadRequestError("Cursor inválido para esta consulta.");
    const [body, signed, extra] = token.split(".");
    if (!body || !signed || extra !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(signed)) throw invalid();
    if (!timingSafeEqual(signCursor(body, secret), Buffer.from(signed, "base64url"))) throw invalid();
    let cursor: Cursor;
    try { cursor = cursorSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8"))); }
    catch { throw invalid(); }
    if (cursor.userId !== scope.userId || cursor.venueId !== scope.venueId || cursor.date !== scope.date ||
        cursor.mode !== scope.mode || cursor.asOf > now) throw invalid();
    if (now - cursor.asOf >= CURSOR_TTL) throw new ScheduleOpportunityCursorExpired();
    return cursor;
}

function present(row: RankedRow, mode: Params["mode"]) {
    const reasons = [
        mode === "exact" ? "EXACT_DATE" : "NEARBY_DATE",
        Number(row.intention) === 45 ? "RECENT_VISIT"
            : Number(row.intention) === 20 ? "PAST_VISIT"
            : Number(row.intention) === 10 ? "KNOWS_VENUE"
            : Number(row.recency) >= 20 ? "RECENT_REQUEST"
            : Number(row.economic) === 20 ? "PRICE_FIT" : null,
    ];
    return {
        proposalId: row.proposalId,
        requestedStart: row.requestedStart.toISOString(),
        requestedEnd: row.requestedEnd.toISOString(),
        eventCategory: row.eventCategory,
        type: row.type,
        guestNumber: row.guestNumber,
        amountCents: row.amountCents === null ? null : Number(row.amountCents),
        reasonCodes: reasons.filter((code): code is string => code !== null),
        reviewCodes: [
            mode === "nearby" ? "CONFIRM_FLEXIBILITY" : null,
            Number(row.priceReview) || mode === "nearby" ? "CHECK_PRICE" : null,
            Number(row.hoursReview) ? "CHECK_HOURS" : null,
            Number(row.optionsReview) ? "CHECK_OPTIONS" : null,
        ].filter((code): code is string => code !== null),
    };
}

export class ScheduleOpportunities {
    constructor(private readonly db: PrismaClient, private readonly secret: string) {}

    async execute(userId: string | undefined, params: Params, now = new Date()) {
        if (!userId) throw new HttpTokenError();
        const { venueId, date, mode } = params;
        const venue = await this.db.venue.findUnique({
            where: { id: venueId },
            select: { organizationId: true, minimumPrice: true, maxGuest: true, openingHour: true, closingHour: true },
        });
        if (!venue) throw new HttpResourceNotFoundError("Espaço");
        const permission = await new PrismaUserVenuePermissionRepository(this.db).getUserVenuePermission({
            userId, venueId, organizationId: venue.organizationId,
        });
        if (!permission) throw new HttpResourceNotFoundError("Espaço");
        const granted = new Set(permission.permissions.split(",").map((value) => value.trim()));
        if (!requiredPermissions.every((value) => granted.has(value))) {
            throw new HttpForbiddenError("Sem permissão para consultar os orçamentos da Agenda.");
        }

        const scope = { userId, venueId, date, mode };
        const cursor = params.cursor ? decodeScheduleOpportunityCursor(params.cursor, scope, +now, this.secret) : undefined;
        const asOf = cursor?.asOf ?? +now;
        const target = parseDateOnlyWallClock(date);
        const targetEnd = new Date(+target + DAY);
        const wallNow = wallClockNow(now);
        const today = parseDateOnlyWallClock(wallNow.toISOString().slice(0, 10));
        if (target < today) throw new HttpBadRequestError("Escolha a data de hoje ou uma data futura.");

        const closingToday = new Date(date + "T" + (venue.closingHour || "23:59") + ":00Z");
        const occupied = await this.db.dateEvent.findFirst({
            where: {
                venueId, startDate: { lt: targetEnd }, endDate: { gt: target },
                AND: [{ endDate: { gt: this.db.dateEvent.fields.startDate } }],
            },
            select: { id: true },
        });
        if (occupied || (+target === +today && venue.closingHour && wallNow >= closingToday)) {
            return { date, mode, availability: "unavailable", items: [], nextCursor: null };
        }

        const started = performance.now();
        const rows = await listRankedOpportunities(this.db, {
            cursor, venue, venueId, mode, target, targetEnd, today, wallNow, asOf, limit: OPPORTUNITY_PAGE_SIZE + 1,
        });
        const items = rows.slice(0, OPPORTUNITY_PAGE_SIZE);
        const last = items[items.length - 1];
        const nextCursor = rows.length > OPPORTUNITY_PAGE_SIZE && last ? encodeScheduleOpportunityCursor({
            ...scope, version: 1, asOf, reviewPriority: Number(last.reviewPriority), score: Number(last.score),
            distance: Number(last.distance), createdAt: last.createdAt.toISOString(), proposalId: last.proposalId,
        }, this.secret) : null;
        console.info("[schedule-opportunities]", { mode, queryMs: Math.round(performance.now() - started), returned: items.length });
        return { date, mode, availability: "free", items: items.map((row) => present(row, mode)), nextCursor };
    }
}
