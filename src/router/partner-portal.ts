import { Request, Response, Router } from "express";
import { ZodError } from "zod";
import { PrismaPortalStore } from "../repositories/in-prisma/partner-portal-in-prisma-repository";
import prismaClient from "../services/prisma-client";
import {
    openFixedPortal,
    openPortalSession,
    PORTAL_DENIED,
    portalAttemptLimiter,
    PortalError,
    PortalStore,
    readPortal,
} from "../use-cases/partners/portal";
import { portalPageSchema, portalSessionSchema } from "../zod/partner-portal";

function clientIp(req: Request): string {
    const forwarded = req.headers["x-forwarded-for"];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const first = raw?.split(",")[0]?.trim();
    return first || req.ip || "unknown";
}

export function writePortalError(res: Response, error: unknown): void {
    if (error instanceof PortalError) {
        if (error.retryAfter) res.set("Retry-After", String(error.retryAfter));
        const title = error.errorCode === "INVALID_CREDENTIAL"
            ? "Credencial invalida"
            : error.errorCode === "DISABLED"
                ? "Acesso desativado"
            : error.errorCode === "RATE_LIMITED"
                ? "Muitas tentativas"
                : error.errorCode === "NOT_FOUND"
                    ? "Nao encontrado"
                    : "Acesso negado";
        res.status(error.status).json({
            title,
            message: error.message,
            code: error.errorCode,
        });
        return;
    }
    if (error instanceof ZodError) {
        res.status(400).json({
            title: "Erro na validacao",
            message: "Corpo invalido.",
            code: "BAD_REQUEST",
        });
        return;
    }
    res.status(500).json({
        title: "Erro",
        message: "Falha ao consultar o painel.",
        code: "UNAVAILABLE",
    });
}

function shield(res: Response): void {
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Robots-Tag", "noindex");
}

export function partnerPortalRoutes(
    store: PortalStore = new PrismaPortalStore(prismaClient),
    limiter = portalAttemptLimiter,
    sellersOnly = false,
): Router {
    const router = Router();
    router.use((_req, res, next) => {
        shield(res);
        next();
    });

    if (!sellersOnly) router.get("/open", async (req, res) => {
        try {
            const venueKey = typeof req.query.venueKey === "string" ? req.query.venueKey : "";
            const contactId = typeof req.query.contactId === "string" ? req.query.contactId : "";
            res.json(await openFixedPortal(store, {
                venueKey,
                contactId,
                ip: clientIp(req),
            }, limiter));
        } catch (error) {
            writePortalError(res, error);
        }
    });

    router.post("/session", async (req, res) => {
        try {
            const body = portalSessionSchema.parse(req.body);
            const issued = await openPortalSession(store, {
                secret: body.secret,
                venueKey: body.venueKey,
                host: body.host,
                origin: req.get("origin"),
                ip: sellersOnly ? req.ip ?? "unknown" : clientIp(req),
                requireSeller: sellersOnly,
            }, limiter);
            res.status(201).json(issued);
        } catch (error) {
            writePortalError(res, error);
        }
    });

    router.get("/me", async (req, res) => {
        try {
            if (req.query.partnerId !== undefined || req.query.sellerId !== undefined || req.query.venueId !== undefined) {
                throw new PortalError("INVALID_CREDENTIAL", PORTAL_DENIED, 401);
            }
            const query = portalPageSchema.parse(req.query);
            const header = req.get("x-partner-session") ?? "";
            res.json(await readPortal(store, {
                session: header,
                limit: query.limit,
                cursor: query.cursor,
                origin: req.get("origin"),
                requireSeller: sellersOnly,
            }));
        } catch (error) {
            writePortalError(res, error);
        }
    });

    return router;
}
