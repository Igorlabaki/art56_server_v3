import { Request, Response, Router } from "express";
import { ZodError, z } from "zod";
import prismaClient from "../services/prisma-client";
import { PrismaSellerAuthStore } from "../repositories/in-prisma/seller-auth-in-prisma-repository";
import { PrismaSellerNoticeStore } from "../repositories/in-prisma/seller-notice-in-prisma-repository";
import { portalPageSchema } from "../zod/partner-portal";
import { GoogleTokenVerifier, verifyGoogleIdToken } from "../use-cases/sellers/google-id-token";
import {
    loginSellerWithGoogle,
    openSellerVenue,
    readSellerPanel,
    readSellerPortal,
    readSellerReport,
    readSellerReportTab,
    SellerAuthError,
    SellerAuthStore,
    sellerLoginLimiter,
    SellerLoginLog,
} from "../use-cases/sellers/seller-auth";
import { listSellerNotices, sellerNoticeQuery, sellerNoticeReadBody, SellerNoticeRow } from "../use-cases/sellers/seller-notice";
import type { PortalItem } from "../use-cases/partners/portal";
import { SellerReportDateError } from "../use-cases/sellers/seller-report";
import { InvalidSellerReportCursor, sellerReportQuerySchema } from "../use-cases/sellers/seller-report-tabs";
import { OriginLimiter } from "../functions/public-surface-limit";
import { InvalidSellerCommissionCursor, listSellerCommissions, SellerCommissionPage, sellerCommissionQuery } from "../use-cases/sellers/seller-commissions";

const googleBody = z.object({ credential: z.string().min(1) });
const venueBody = z.object({ selection: z.string().min(1), venueId: z.string().min(1) });
export interface SellerNoticeStore {
    list(partnershipId: string): Promise<SellerNoticeRow[]>;
    markRead(partnershipId: string, ids: string[] | "all", at: string): Promise<void>;
    proposal(partnershipId: string, noticeId: string): Promise<PortalItem | null>;
}

function clientIp(req: Request): string {
    const forwarded = req.headers["x-forwarded-for"];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const first = raw?.split(",")[0]?.trim();
    return first || req.ip || "unknown";
}

function writeError(res: Response, error: unknown): void {
    if (error instanceof SellerAuthError) {
        if (error.retryAfter) res.set("Retry-After", String(error.retryAfter));
        res.status(error.status).json({ message: error.message });
        return;
    }
    if (error instanceof SellerReportDateError) {
        console.error(JSON.stringify({ message: "seller_report_date", date: error.date }));
        res.status(500).json({ message: "Falha ao consultar o painel." });
        return;
    }
    if (error instanceof ZodError) {
        res.status(400).json({ message: "Corpo inválido." });
        return;
    }
    res.status(500).json({ message: "Falha ao consultar o painel." });
}

function logSellerLogin(event: SellerLoginLog): void {
    console.info(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "info",
        message: "seller_login",
        result: event.result,
        venueCount: event.venueCount,
    }));
}

export function sellerAuthRoutes(
    store: SellerAuthStore = new PrismaSellerAuthStore(prismaClient),
    verify: GoogleTokenVerifier = verifyGoogleIdToken,
    limiter: OriginLimiter = sellerLoginLimiter,
    audience: string = process.env.GOOGLE_CLIENT_ID ?? "",
    notices: SellerNoticeStore = new PrismaSellerNoticeStore(prismaClient),
    commissions: (scope: { partnershipId: string; venueId: string }, query: { limit?: number; cursor?: string }) => Promise<SellerCommissionPage> =
        (scope, query) => listSellerCommissions(prismaClient, scope, query),
): Router {
    const router = Router();
    router.use((_req, res, next) => {
        res.set("Cache-Control", "private, no-store");
        res.set("Referrer-Policy", "no-referrer");
        res.set("X-Robots-Tag", "noindex");
        next();
    });

    router.post("/google", async (req, res) => {
        try {
            const body = googleBody.parse(req.body);
            const issued = await loginSellerWithGoogle(store, {
                credential: body.credential,
                audience,
                ip: clientIp(req),
            }, verify, limiter, new Date(), logSellerLogin);
            res.status(201).json(issued);
        } catch (error) {
            writeError(res, error);
        }
    });

    router.post("/venue", async (req, res) => {
        try {
            const body = venueBody.parse(req.body);
            const issued = await openSellerVenue(store, {
                selection: body.selection,
                venueId: body.venueId,
                ip: clientIp(req),
            }, limiter, new Date(), logSellerLogin);
            res.status(201).json(issued);
        } catch (error) {
            writeError(res, error);
        }
    });

    router.get("/me", async (req, res) => {
        try {
            const query = portalPageSchema.parse(req.query);
            const header = req.get("x-seller-session") ?? "";
            res.json(await readSellerPortal(store, header, { limit: query.limit, cursor: query.cursor }));
        } catch (error) {
            writeError(res, error);
        }
    });

    router.get("/commissions", async (req, res) => {
        try {
            const query = sellerCommissionQuery.parse(req.query);
            const panel = await readSellerPanel(store, req.get("x-seller-session") ?? "");
            res.json(await commissions({ partnershipId: panel.partnershipId, venueId: panel.venueId }, query));
        } catch (error) {
            if (error instanceof InvalidSellerCommissionCursor) {
                res.status(400).json({ message: "Paginação inválida." });
                return;
            }
            writeError(res, error);
        }
    });

    router.get("/reports", async (req, res) => {
        try {
            const query = sellerReportQuerySchema.parse(req.query);
            const header = req.get("x-seller-session") ?? "";
            res.json(query.tab
                ? await readSellerReportTab(store, header, { ...query, tab: query.tab })
                : await readSellerReport(store, header, query));
        } catch (error) {
            if (error instanceof InvalidSellerReportCursor) {
                res.status(400).json({ message: "Paginação inválida." });
                return;
            }
            writeError(res, error);
        }
    });

    router.get("/notices", async (req, res) => {
        try {
            const query = sellerNoticeQuery.parse(req.query);
            const panel = await readSellerPanel(store, req.get("x-seller-session") ?? "");
            const rows = await notices.list(panel.partnershipId);
            res.json(listSellerNotices(rows, { ...query, partnershipId: panel.partnershipId }));
        } catch (error) {
            writeError(res, error);
        }
    });

    router.post("/notices/read", async (req, res) => {
        try {
            const body = sellerNoticeReadBody.parse(req.body);
            const panel = await readSellerPanel(store, req.get("x-seller-session") ?? "");
            await notices.markRead(panel.partnershipId, "all" in body ? "all" : body.ids, new Date().toISOString());
            res.status(204).end();
        } catch (error) {
            writeError(res, error);
        }
    });

    router.get("/notices/:noticeId/proposal", async (req, res) => {
        try {
            const panel = await readSellerPanel(store, req.get("x-seller-session") ?? "");
            const noticeId = z.string().min(1).max(64).parse(req.params.noticeId);
            res.json({ proposal: await notices.proposal(panel.partnershipId, noticeId) });
        } catch (error) {
            writeError(res, error);
        }
    });

    return router;
}
