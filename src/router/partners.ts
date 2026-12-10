import { Router, Request, Response } from "express";
import { ZodError } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { partnerAccess } from "../middleware/partnerAccess";
import { PartnerAccessError } from "../functions/partner-credential";
import { PartnerLinkError } from "../functions/partner-link";
import { PartnerAccessService } from "../use-cases/partners/access";
import { SettlementError, readPartnerLedger, recordPartnerCorrection, recordPartnerPayment } from "../use-cases/partners/settlement";
import { PrismaPartnerAccessRepository } from "../repositories/in-prisma/partner-access-in-prisma-repository";
import { PrismaPortalStore } from "../repositories/in-prisma/partner-portal-in-prisma-repository";
import { previewPortal } from "../use-cases/partners/portal";
import { writePortalError } from "./partner-portal";
import { portalPageSchema } from "../zod/partner-portal";
import prismaClient from "../services/prisma-client";
import { AuthenticatedRequest } from "../types/authenticated-request";
import {
    issuePartnerAccessSchema,
    ledgerQuerySchema,
    partnerParamsSchema,
    paymentBodySchema,
    paymentParamsSchema,
    readIfMatch,
    reversalBodySchema,
    reversalParamsSchema,
    savePartnerSchema,
} from "../zod/partners";

export const partnerRoutes = Router({ mergeParams: true });

partnerRoutes.use(ensureAuthenticate, (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Robots-Tag", "noindex");
    next();
});

partnerRoutes.get("/access-probe/origin", partnerAccess("origin"), (_req, res) => {
    res.status(204).end();
});

partnerRoutes.post("/access-probe/payout", partnerAccess("pay"), (_req, res) => {
    res.status(501).json({
        title: "Não disponível",
        message: "Baixa fora desta fase.",
        code: "NOT_IN_PHASE",
    });
});

function partnerService(): PartnerAccessService {
    return new PartnerAccessService(new PrismaPartnerAccessRepository(prismaClient));
}

function actor(req: Request): string {
    return (req as AuthenticatedRequest).user?.id ?? "";
}

function sendPartnerError(res: Response, error: unknown): void {
    if (error instanceof PartnerAccessError) {
        res.status(error.status).json({
            title: error.title,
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
    if (error instanceof SettlementError) {
        res.status(error.status).json({
            title: error.title,
            message: error.message,
            code: error.errorCode,
        });
        return;
    }
    if (error instanceof PartnerLinkError && error.code === "WRITES_DISABLED") {
        res.status(403).json({
            title: "Acesso negado",
            message: "Acesso negado.",
            code: "WRITES_DISABLED",
        });
        return;
    }
    res.status(500).json({
        title: "Erro",
        message: "Falha ao gravar a parceria.",
        code: "UNAVAILABLE",
    });
}

function idempotencyKey(header: unknown): string {
    const raw = Array.isArray(header) ? header[0] : header;
    if (typeof raw !== "string") {
        throw new SettlementError("BAD_REQUEST", "IDEMPOTENCY_KEY_REQUIRED", "Erro na validacao", "Informe a chave de idempotência.");
    }
    return raw;
}

partnerRoutes.get("/:contactId/preview", async (req, res) => {
    try {
        const params = partnerParamsSchema.parse(req.params);
        const query = portalPageSchema.parse(req.query);
        res.json(await previewPortal(new PrismaPortalStore(prismaClient), {
            userId: actor(req),
            venueId: params.venueId,
            contactId: params.contactId,
            limit: query.limit,
            cursor: query.cursor,
        }));
    } catch (error) {
        writePortalError(res, error);
    }
});

partnerRoutes.get("/:contactId/ledger", partnerAccess("ledger"), async (req, res) => {
    try {
        const params = partnerParamsSchema.parse(req.params);
        const query = ledgerQuerySchema.parse(req.query);
        res.json(await readPartnerLedger(prismaClient, {
            venueId: params.venueId,
            contactId: params.contactId,
            limit: query.limit,
            status: query.status,
            from: query.from,
            to: query.to,
            cursor: query.cursor,
        }));
    } catch (error) {
        sendPartnerError(res, error);
    }
});

partnerRoutes.post("/:contactId/commissions/:commissionId/payments", partnerAccess("pay"), async (req, res) => {
    try {
        const params = paymentParamsSchema.parse(req.params);
        const body = paymentBodySchema.parse(req.body);
        const paid = await recordPartnerPayment(prismaClient, {
            venueId: params.venueId,
            contactId: params.contactId,
            commissionId: params.commissionId,
            actorId: actor(req),
            idempotencyKey: idempotencyKey(req.headers["idempotency-key"]),
            expectedVersion: body.expectedVersion,
            amount: body.amount,
            effectiveDate: body.effectiveDate,
            method: body.method,
            note: body.note,
        });
        res.status(201).json(paid);
    } catch (error) {
        sendPartnerError(res, error);
    }
});

partnerRoutes.post("/:contactId/payments/:movementId/reversals", partnerAccess("correct"), async (req, res) => {
    try {
        const params = reversalParamsSchema.parse(req.params);
        const body = reversalBodySchema.parse(req.body);
        const corrected = await recordPartnerCorrection(prismaClient, {
            venueId: params.venueId,
            contactId: params.contactId,
            movementId: params.movementId,
            actorId: actor(req),
            idempotencyKey: idempotencyKey(req.headers["idempotency-key"]),
            expectedVersion: body.expectedVersion,
            reason: body.reason,
            effectiveDate: body.effectiveDate,
            authorized: true,
        });
        res.status(201).json(corrected);
    } catch (error) {
        sendPartnerError(res, error);
    }
});

partnerRoutes.get("/:contactId", partnerAccess("manage"), async (req, res) => {
    try {
        const params = partnerParamsSchema.parse(req.params);
        res.json(await partnerService().get(params.venueId, params.contactId));
    } catch (error) {
        sendPartnerError(res, error);
    }
});

partnerRoutes.put("/:contactId", partnerAccess("manage"), async (req, res) => {
    try {
        const params = partnerParamsSchema.parse(req.params);
        const body = savePartnerSchema.parse(req.body);
        res.json(await partnerService().save({
            venueId: params.venueId,
            contactId: params.contactId,
            actorId: actor(req),
            enabled: body.enabled,
            rateBps: body.rateBps,
            expectedVersion: body.expectedVersion,
        }));
    } catch (error) {
        sendPartnerError(res, error);
    }
});

partnerRoutes.post("/:contactId/access", partnerAccess("manage"), async (req, res) => {
    try {
        const params = partnerParamsSchema.parse(req.params);
        const body = issuePartnerAccessSchema.parse(req.body);
        const issued = await partnerService().issue({
            venueId: params.venueId,
            contactId: params.contactId,
            actorId: actor(req),
            rotate: body.rotate === true,
            expectedVersion: body.expectedVersion,
        });
        res.status(201).json(issued);
    } catch (error) {
        sendPartnerError(res, error);
    }
});

partnerRoutes.delete("/:contactId/access", partnerAccess("manage"), async (req, res) => {
    try {
        const params = partnerParamsSchema.parse(req.params);
        const expectedVersion = readIfMatch(req.headers["if-match"]);
        if (expectedVersion === null) {
            res.status(400).json({
                title: "Erro na validacao",
                message: "Versao ausente.",
                code: "BAD_REQUEST",
            });
            return;
        }
        await partnerService().revoke({
            venueId: params.venueId,
            contactId: params.contactId,
            actorId: actor(req),
            expectedVersion,
        });
        res.status(204).end();
    } catch (error) {
        sendPartnerError(res, error);
    }
});
