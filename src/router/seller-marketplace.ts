import { Request, RequestHandler, Response, Router } from "express";
import { Prisma, PrismaClient } from "@prisma/client";
import { z, ZodError } from "zod";
import { partnerTokenDigest } from "../functions/partner-credential";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { sellerAccess } from "../middleware/partnerAccess";
import { PrismaSellerAuthStore } from "../repositories/in-prisma/seller-auth-in-prisma-repository";
import { PrismaSellerNoticeStore } from "../repositories/in-prisma/seller-notice-in-prisma-repository";
import prismaClient from "../services/prisma-client";
import type { AuthenticatedRequest } from "../types/authenticated-request";
import {
    accountPartnership, activeSellerPartnership, loginSellerAccount, sellerAccountDenied, sellerAccountForSession,
    sellerAccountCapabilities, SellerMarketError, sellerResourceMissing, VerifySellerIdentity, verifySellerIdentity,
} from "../use-cases/sellers/seller-account";
import {
    ApplicationActor, countPendingSellerApplications, createSellerApplication, listApplicationNotices, listSellerApplications,
    readApplicationNotices, replySellerApplication, SellerApplicationConflict, sellerApplicationDetail, sellerReactivationCandidate,
} from "../use-cases/sellers/seller-applications";
import {
    discoverSellers, discoverVenues, discoveryQuery, marketId, marketPage, readMarketCursor, readSellerPublication,
    readVenuePublication, sellerDiscoveryDetail, sellerPublication, updateSellerPublication, updateVenuePublication,
    venueDiscoveryDetail, venuePublication,
} from "../use-cases/sellers/seller-discovery";
import { listSellerNotices, sellerNoticeQuery, sellerNoticeReadBody } from "../use-cases/sellers/seller-notice";
import { sellerReport } from "../use-cases/sellers/seller-report";
import { InvalidSellerReportCursor, sellerReportQuerySchema } from "../use-cases/sellers/seller-report-tabs";
import { portalPageSchema } from "../zod/partner-portal";
import { sellerSpaceVenueSelect, toSellerSpaceItem } from "../use-cases/sellers/seller-space-card";
import { InvalidSellerCommissionCursor, listSellerCommissions, sellerCommissionQuery } from "../use-cases/sellers/seller-commissions";
import { acceptSellerIncentive, listSellerIncentives } from "../use-cases/sellers/seller-incentives";

const credential = z.object({ credential: z.string().trim().min(1).max(12000) });
const rate = z.number().int().min(0).max(10000);
const reactivation = z.object({ partnershipId: marketId, version: z.number().int().min(0) }).optional();
const newSellerOffer = z.object({ venueId: marketId, rateBps: rate });
const newVenueOffer = z.object({ sellerAccountId: marketId, rateBps: rate, reactivation });
const reply = z.object({
    expectedVersion: z.number().int().min(1), offerRevision: z.number().int().min(1).max(2),
    rateBps: rate.optional(), reactivation,
});
const action = z.enum(["accept", "counter", "decline", "withdraw"]);
const statusPage = marketPage.extend({ status: z.enum(["PENDING_RESPONSE", "COUNTERED", "ACCEPTED", "DECLINED", "WITHDRAWN"]).optional() });
const noticesPage = marketPage.extend({ read: z.enum(["read", "unread"]).optional() });
const idsBody = z.object({ ids: z.array(marketId).min(1).max(50) });

function noCache(_req: Request, res: Response, next: () => void) {
    res.set({ "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" });
    next();
}

function handler(run: (req: Request, res: Response) => Promise<void>): RequestHandler {
    return (req, res) => {
        void run(req, res).catch((error: unknown) => {
            if (error instanceof SellerMarketError) {
                if (error.status === 429) res.set("Retry-After", "60");
                res.status(error.status).json({ code: error.code, message: error.message,
                    ...(error instanceof SellerApplicationConflict ? { applicationId: error.applicationId } : {}),
                });
                return;
            }
            if (error instanceof ZodError) {
                res.status(422).json({ code: "INVALID_INPUT", message: "Confira os dados informados." });
                return;
            }
            console.error(JSON.stringify({ service: "seller_marketplace", event: "request_failed",
                errorCode: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : "UNEXPECTED",
            }));
            res.status(500).json({ code: "INTERNAL_ERROR", message: "Não foi possível concluir esta ação." });
        });
    };
}

function getCredential(req: Request) {
    return req.get("x-seller-session") ?? "";
}
function key(req: Request) {
    return z.string().trim().min(8).max(128).parse(req.get("Idempotency-Key"));
}
function venueActor(req: Request): Extract<ApplicationActor, { kind: "VENUE" }> {
    return { kind: "VENUE", id: (req as AuthenticatedRequest).user.id, venueId: marketId.parse(req.params.venueId) };
}

async function consumeRate(db: PrismaClient, scope: string, max: number) {
    const bucket = new Date(Math.floor(Date.now() / 60000) * 60000);
    const digest = partnerTokenDigest(scope);
    await db.$executeRaw`INSERT INTO seller_market_rate (\`key\`, bucket, hits) VALUES (${digest}, ${bucket}, 1)
        ON DUPLICATE KEY UPDATE hits = hits + 1`;
    const value = await db.sellerMarketRate.findUnique({ where: { key_bucket: { key: digest, bucket } }, select: { hits: true } });
    if (!value || value.hits > max) throw new SellerMarketError(429, "RATE_LIMIT", "Muitas tentativas. Tente novamente em instantes.");
}

export function sellerAccountRoutes(db = prismaClient, verify: VerifySellerIdentity = verifySellerIdentity) {
    const router = Router();
    const legacy = new PrismaSellerAuthStore(db);
    const notices = new PrismaSellerNoticeStore(db);
    router.use(noCache);

    const withAccount = (run: (req: Request, res: Response, actor: Extract<ApplicationActor, { kind: "SELLER" }>, displayName: string | null) => Promise<void>) =>
        handler(async (req, res) => {
            const account = await sellerAccountForSession(db, getCredential(req));
            await run(req, res, { kind: "SELLER", id: account.id }, account.displayName);
        });

    router.post("/google", handler(async (req, res) => {
        const input = credential.parse(req.body);
        await consumeRate(db, `login:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`, 30);
        const identity = await verify(input.credential);
        if (!identity) throw sellerAccountDenied();
        await consumeRate(db, `identity:${identity.sub}`, 8);
        res.status(201).json(await loginSellerAccount(db, identity));
    }));
    router.get("/me", withAccount( async (_req, res, actor, displayName) => {
        res.json({ account: { id: actor.id, displayName }, capabilities: sellerAccountCapabilities(actor.id) });
    }));
    router.post("/logout", handler(async (req, res) => {
        const token = getCredential(req);
        if (token && token.length <= 128) await db.sellerAccountSession.updateMany({
            where: { digest: partnerTokenDigest(token), revokedAt: null }, data: { revokedAt: new Date() },
        });
        res.status(204).end();
    }));
    router.get("/spaces", withAccount( async (req, res, actor) => {
        const input = marketPage.parse(req.query);
        const cursor = readMarketCursor(input.cursor, 1);
        const rows = await db.partnership.findMany({
            where: { sellerAccountId: actor.id, ...activeSellerPartnership, venueId: cursor ? { gt: cursor[0] } : undefined },
            orderBy: { venueId: "asc" }, take: input.limit + 1,
            select: { venue: { select: sellerSpaceVenueSelect } },
        });
        const items = rows.slice(0, input.limit).map(({ venue }) => toSellerSpaceItem(venue));
        const last = items[items.length - 1];
        res.json({ items, nextCursor: rows.length > input.limit && last ? Buffer.from(JSON.stringify([last.venueId])).toString("base64url") : null });
    }));
    const space = (run: (req: Request, res: Response, partnershipId: string, name: string, sellerAccountId: string) => Promise<void>) =>
        withAccount(async (req, res, actor) => {
            const partnership = await accountPartnership(db, actor.id, marketId.parse(req.params.venueId));
            await run(req, res, partnership.id, partnership.venue.name, actor.id);
        });
    router.get("/spaces/:venueId/incentives", space(async (req, res, partnershipId, _name, sellerAccountId) => {
        res.json(await listSellerIncentives(db, { venueId: req.params.venueId, partnershipId }, sellerAccountId));
    }));
    router.post("/spaces/:venueId/incentives/:versionId/accept", space(async (req, res, partnershipId, _name, sellerAccountId) => {
        const versionId = z.string().uuid().parse(req.params.versionId);
        await acceptSellerIncentive(db, { venueId: req.params.venueId, partnershipId }, sellerAccountId, versionId);
        res.sendStatus(204);
    }));
    router.get("/spaces/:venueId/commissions", space(async (req, res, partnershipId) => {
        const query = sellerCommissionQuery.parse(req.query);
        try {
            res.json(await listSellerCommissions(db, { partnershipId, venueId: req.params.venueId }, query));
        } catch (error) {
            if (!(error instanceof InvalidSellerCommissionCursor)) throw error;
            res.status(400).json({ code: "INVALID_INPUT", message: "Paginação inválida." });
        }
    }));
    router.get("/spaces/:venueId/overview", space(async (req, res, partnershipId) => {
        const { limit, cursor } = portalPageSchema.parse(req.query);
        const result = await legacy.projection(partnershipId, limit, cursor);
        if (!result) throw sellerResourceMissing();
        res.json(result);
    }));
    router.get("/spaces/:venueId/link", space(async (_req, res, partnershipId) => {
        const result = await legacy.projection(partnershipId, 1);
        if (!result) throw sellerResourceMissing();
        res.json({ venue: result.venue, publicCode: result.publicCode, linkTreeUrl: result.linkTreeUrl });
    }));
    router.get("/spaces/:venueId/reports", space(async (req, res, partnershipId, _name, sellerAccountId) => {
        const parsed = sellerReportQuerySchema.safeParse(req.query);
        if (!parsed.success) {
            if (!("tab" in req.query) && !("cursor" in req.query)) throw parsed.error;
            res.status(400).json({ message: "Período ou aba inválida." });
            return;
        }
        const query = parsed.data;
        if (query.tab) {
            try {
                const report = await legacy.reportTab({ venueId: req.params.venueId, partnershipId, sellerAccountId }, { ...query, tab: query.tab });
                if (!report) throw sellerResourceMissing();
                res.json(report);
            } catch (error) {
                if (!(error instanceof InvalidSellerReportCursor)) throw error;
                res.status(400).json({ message: "Paginação inválida." });
            }
            return;
        }
        const orders = await legacy.ordersFor(partnershipId);
        if (!orders) throw sellerResourceMissing();
        res.json(sellerReport(orders, query.year, query.month));
    }));
    router.get("/spaces/:venueId/notices", space(async (req, res, partnershipId) => {
        const query = sellerNoticeQuery.parse(req.query);
        res.json(listSellerNotices(await notices.list(partnershipId), { ...query, partnershipId }));
    }));
    router.post("/spaces/:venueId/notices/read", space(async (req, res, partnershipId) => {
        const body = sellerNoticeReadBody.parse(req.body);
        await notices.markRead(partnershipId, "all" in body ? "all" : body.ids, new Date().toISOString());
        res.status(204).end();
    }));
    router.get("/spaces/:venueId/notices/:noticeId/proposal", space(async (req, res, partnershipId) => {
        const noticeId = marketId.parse(req.params.noticeId);
        res.json({ proposal: await notices.proposal(partnershipId, noticeId) });
    }));

    router.get("/discovery-profile", withAccount( async (_req, res, actor) => {
        res.json(await readSellerPublication(db, actor.id));
    }));
    router.patch("/discovery-profile", withAccount( async (req, res, actor) => {
        res.json(await updateSellerPublication(db, actor.id, sellerPublication.parse(req.body)));
    }));
    router.get("/discovery", withAccount( async (req, res, actor) => {
        res.json(await discoverVenues(db, discoveryQuery.parse(req.query), actor.id));
    }));
    router.get("/discovery/:venueId", withAccount( async (req, res, actor) => {
        res.json(await venueDiscoveryDetail(db, marketId.parse(req.params.venueId), actor.id));
    }));
    router.post("/applications", withAccount( async (req, res, actor) => {
        await consumeRate(db, `seller-applications:${actor.id}`, 15);
        res.status(201).json(await createSellerApplication(db, actor, {
            ...newSellerOffer.parse(req.body), sellerAccountId: actor.id,
        }, key(req)));
    }));
    router.get("/applications", withAccount( async (req, res, actor) => {
        res.json(await listSellerApplications(db, actor, statusPage.parse(req.query)));
    }));
    router.get("/applications/pending-count", withAccount(async (_req, res, actor) => {
        res.json({ count: await countPendingSellerApplications(db, actor) });
    }));
    router.get("/applications/:id", withAccount( async (req, res, actor) => {
        res.json(await sellerApplicationDetail(db, actor, marketId.parse(req.params.id)));
    }));
    router.post("/applications/:id/:action", withAccount( async (req, res, actor) => {
        await consumeRate(db, `seller-applications:${actor.id}`, 15);
        res.json(await replySellerApplication(db, actor, {
            ...reply.parse(req.body), reactivation: undefined, applicationId: marketId.parse(req.params.id), action: action.parse(req.params.action),
        }, key(req)));
    }));
    router.get("/application-notices", withAccount( async (req, res, actor) => {
        res.json(await listApplicationNotices(db, actor, noticesPage.parse(req.query)));
    }));
    router.post("/application-notices/read", withAccount( async (req, res, actor) => {
        await readApplicationNotices(db, actor, idsBody.parse(req.body).ids);
        res.status(204).end();
    }));
    return router;
}

export function venueSellerMarketplaceRoutes(db = prismaClient) {
    const router = Router({ mergeParams: true });
    const scope = (permission: "read" | "manage", run: (req: Request, res: Response, actor: ReturnType<typeof venueActor>) => Promise<void>) =>
        [noCache, ensureAuthenticate, sellerAccess(permission, { db }), handler(async (req, res) => {
            await run(req, res, venueActor(req));
        })] as const;
    router.get("/seller-recruitment", ...scope("read", async (_req, res, actor) => {
        res.json(await readVenuePublication(db, actor.venueId));
    }));
    router.patch("/seller-recruitment", ...scope("manage", async (req, res, actor) => {
        res.json(await updateVenuePublication(db, actor.venueId, actor.id, venuePublication.parse(req.body)));
    }));
    router.get("/seller-discovery", ...scope("read", async (req, res) => {
        res.json(await discoverSellers(db, discoveryQuery.parse(req.query)));
    }));
    router.get("/seller-discovery/:id", ...scope("read", async (req, res, actor) => {
        const id = marketId.parse(req.params.id);
        const profile = await sellerDiscoveryDetail(db, id);
        res.json({ ...profile, reactivation: await sellerReactivationCandidate(db, actor.venueId, id) });
    }));
    router.get("/seller-applications", ...scope("read", async (req, res, actor) => {
        res.json(await listSellerApplications(db, actor, statusPage.parse(req.query)));
    }));
    router.get("/seller-applications/pending-count", ...scope("read", async (_req, res, actor) => {
        res.json({ count: await countPendingSellerApplications(db, actor) });
    }));
    router.post("/seller-applications", ...scope("manage", async (req, res, actor) => {
        await consumeRate(db, `venue-applications:${actor.venueId}`, 30);
        res.status(201).json(await createSellerApplication(db, actor, { ...newVenueOffer.parse(req.body), venueId: actor.venueId }, key(req)));
    }));
    router.get("/seller-applications/:id", ...scope("read", async (req, res, actor) => {
        res.json(await sellerApplicationDetail(db, actor, marketId.parse(req.params.id)));
    }));
    router.post("/seller-applications/:id/:action", ...scope("manage", async (req, res, actor) => {
        await consumeRate(db, `venue-applications:${actor.venueId}`, 30);
        res.json(await replySellerApplication(db, actor, {
            ...reply.parse(req.body), applicationId: marketId.parse(req.params.id), action: action.parse(req.params.action),
        }, key(req)));
    }));
    router.get("/seller-application-notices", ...scope("read", async (req, res, actor) => {
        res.json(await listApplicationNotices(db, actor, noticesPage.parse(req.query)));
    }));
    router.post("/seller-application-notices/read", ...scope("read", async (req, res, actor) => {
        await readApplicationNotices(db, actor, idsBody.parse(req.body).ids);
        res.status(204).end();
    }));
    return router;
}
