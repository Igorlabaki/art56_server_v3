import { Prisma } from "@prisma/client";
import { Request, Response, Router } from "express";
import { z, ZodError } from "zod";
import { parseSellerSettings, parseSellerUpdate, sellerAuditSnapshot, sellerListQuerySchema, sellerListSummary, sellerPageWhere, sellerSummaryWhere, serializeSellerCommercial, serializeSellerDetail } from "../zod/sellers";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { sellerAccess } from "../middleware/partnerAccess";
import { PartnerAccessError, assertPartnerRate, assertSellerActivationEmail, partnerPublicCode } from "../functions/partner-credential";
import { recordSellerNotice } from "../use-cases/sellers/seller-notice";
import { PartnerLinkError, partnerCodeDigest } from "../functions/partner-link";
import { firstSellerActivation } from "../use-cases/sellers/seller-activation";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { readPartnerLedger, recordPartnerCorrection, recordPartnerPayment, SettlementError } from "../use-cases/partners/settlement";
import { issuePartnerAccessSchema, ledgerQuerySchema, paymentBodySchema, readIfMatch, reversalBodySchema } from "../zod/partners";
import { PartnerAccessService } from "../use-cases/partners/access";
import { PrismaPartnerAccessRepository } from "../repositories/in-prisma/partner-access-in-prisma-repository";
import { PrismaPortalStore } from "../repositories/in-prisma/partner-portal-in-prisma-repository";
import { previewSellerPortal } from "../use-cases/partners/portal";
import { writePortalError } from "./partner-portal";
import { portalPageSchema } from "../zod/partner-portal";
import { SellerMarketError } from "../use-cases/sellers/seller-account";
import {
    publishSellerIncentive, retireSellerIncentive, sellerCategoryRateBody, sellerCommissionSettings,
    sellerIncentiveBody, setSellerCategoryRate,
} from "../use-cases/sellers/seller-incentives";
import prisma from "../services/prisma-client";
import { auditSellerLinkTree, lockSellerLinkTree } from "../use-cases/sellers/seller-link-tree";

const sellerSelect = {
    id: true,
    sellerName: true,
    contactId: true,
    enabled: true,
    rateBps: true,
    publicCode: true,
    version: true,
    contact: { select: { name: true } },
} satisfies Prisma.PartnershipSelect;
const sellerDetailSelect = {
    ...sellerSelect,
    sellerLegalName: true,
    sellerWhatsapp: true,
    sellerEmail: true,
    sellerPix: true,
    sellerDocument: true,
    sellerHolderName: true,
} satisfies Prisma.PartnershipSelect;

function payoutData(input: ReturnType<typeof parseSellerSettings>) {
    return {
        sellerName: input.name,
        sellerLegalName: input.legalName,
        sellerWhatsapp: input.whatsapp,
        sellerEmail: input.email,
        sellerPix: input.pix,
        sellerDocument: input.document,
        sellerHolderName: input.holderName,
        contactId: input.partnerContactId,
        enabled: input.enabled,
        rateBps: input.rateBps,
    };
}

const DUPLICATE_SELLER = "Já existe um vendedor vinculado a este parceiro.";

export function sellerFailure(error: unknown): { status: number; body: { message: string; code?: string } } {
    if (error instanceof SellerMarketError) {
        return { status: error.status, body: { message: error.message, code: error.code } };
    }
    if (error instanceof ZodError) {
        return { status: 400, body: { message: "Confira os dados do vendedor." } };
    }
    if (error instanceof PartnerAccessError) {
        return { status: error.status, body: { message: error.message, code: error.errorCode } };
    }
    if (error instanceof SettlementError) {
        return { status: error.status, body: { message: error.message, code: error.errorCode } };
    }
    if (error instanceof PartnerLinkError && error.code === "WRITES_DISABLED") {
        return { status: 403, body: { message: "Acesso negado.", code: "WRITES_DISABLED" } };
    }
    if (error instanceof PartnerLinkError && error.code === "DUPLICATE") {
        return { status: 409, body: { message: DUPLICATE_SELLER } };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return { status: 409, body: { message: DUPLICATE_SELLER } };
    }
    return { status: 500, body: { message: "Não foi possível concluir a operação." } };
}

function sellerError(res: Response, error: unknown) {
    const failure = sellerFailure(error);
    return res.status(failure.status).json(failure.body);
}

async function assertSupplier(tx: Prisma.TransactionClient, venueId: string, contactId: string | null) {
    if (contactId === null) return;
    const contact = await tx.contact.findFirst({
        where: { id: contactId, venueId, type: "SUPPLIER" },
        select: { id: true },
    });
    if (!contact) {
        throw new PartnerAccessError("UNPROCESSABLE", "INVALID_SUPPLIER", "Vendedor", "Selecione um parceiro deste espaço.");
    }
}

function actor(req: Request) {
    return (req as AuthenticatedRequest).user.id;
}

function settlementIdentity(req: Request) {
    return { venueId: req.params.venueId, sellerId: req.params.sellerId };
}

function settlementKey(req: Request) {
    return z.string().trim().min(8).max(128).parse(req.get("Idempotency-Key"));
}

export const sellerRoutes = Router({ mergeParams: true });

sellerRoutes.use(ensureAuthenticate, (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    next();
});

sellerRoutes.get("/", sellerAccess("read"), async (req, res) => {
    try {
        const { q, page, status, summary } = sellerListQuerySchema.parse(req.query);
        const where = sellerPageWhere(req.params.venueId, q, status);
        const pageSize = 30;
        const findPage = () => prisma.partnership.findMany({
            where,
            select: sellerSelect,
            orderBy: [{ sellerName: "asc" }, { id: "asc" }],
            skip: (page - 1) * pageSize,
            take: pageSize,
        });
        if (!summary) {
            const [items, total] = await prisma.$transaction([
                findPage(),
                prisma.partnership.count({ where }),
            ]);
            res.json({ items: items.map(serializeSellerCommercial), page, pageSize, total });
            return;
        }
        const summaryWhere = sellerSummaryWhere(req.params.venueId, q);
        const [items, total, active, inactive] = await prisma.$transaction([
            findPage(),
            prisma.partnership.count({ where }),
            prisma.partnership.count({ where: { ...summaryWhere, enabled: true } }),
            prisma.partnership.count({ where: { ...summaryWhere, enabled: false } }),
        ]);
        res.json({
            items: items.map(serializeSellerCommercial),
            page,
            pageSize,
            total,
            summary: sellerListSummary(active, inactive),
        });
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.get("/partner-options", sellerAccess("manage"), async (req, res) => {
    try {
        const { q } = sellerListQuerySchema.parse(req.query);
        const items = await prisma.contact.findMany({
            where: { venueId: req.params.venueId, type: "SUPPLIER", ...(q ? { name: { contains: q } } : {}) },
            select: { id: true, name: true },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            take: 30,
        });
        res.json({ items });
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.get("/commission-settings", sellerAccess("read"), async (req, res) => {
    try {
        res.json(await sellerCommissionSettings(prisma, req.params.venueId));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.get("/:sellerId/commission-settings", sellerAccess("read"), async (req, res) => {
    try {
        res.json(await sellerCommissionSettings(prisma, req.params.venueId, req.params.sellerId));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.put("/:sellerId/category-rates/:categoryId", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        const { rateBps } = sellerCategoryRateBody.parse(req.body);
        await setSellerCategoryRate(prisma, { venueId: req.params.venueId, partnershipId: req.params.sellerId },
            z.string().uuid().parse(req.params.categoryId), rateBps);
        res.sendStatus(204);
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.post("/incentives", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        res.status(201).json(await publishSellerIncentive(prisma, req.params.venueId, sellerIncentiveBody.parse(req.body)));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.put("/incentives/:versionId", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        const versionId = z.string().uuid().parse(req.params.versionId);
        res.json(await publishSellerIncentive(prisma, req.params.venueId, sellerIncentiveBody.parse(req.body), versionId));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.delete("/incentives/:versionId", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        await retireSellerIncentive(prisma, req.params.venueId, z.string().uuid().parse(req.params.versionId));
        res.sendStatus(204);
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.get("/:sellerId", sellerAccess("read"), async (req, res) => {
    try {
        const row = await prisma.partnership.findFirst({
            where: { id: req.params.sellerId, venueId: req.params.venueId },
            select: sellerDetailSelect,
        });
        if (!row) {
            res.status(404).json({ message: "Vendedor indisponível." });
            return;
        }
        res.json(serializeSellerDetail(row));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.post("/", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        const input = parseSellerSettings(req.body);
        const venueId = req.params.venueId;
        assertPartnerRate(true, input.rateBps);
        assertSellerActivationEmail(input.enabled, input.email);
        const publicCode = partnerPublicCode();
        const row = await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
            await assertSupplier(tx, venueId, input.partnerContactId);
            if (input.email && await tx.partnership.findFirst({
                where: { venueId, sellerAccountId: { not: null }, sellerEmail: input.email },
                select: { id: true },
            })) throw new PartnerAccessError("CONFLICT", "SELLER_ACCOUNT_LINKED", "Vendedor", "Já há uma ficha vinculada a este e-mail.");
            const created = await tx.partnership.create({
                data: {
                    venueId, ...payoutData(input), sellerManaged: true, publicCode,
                    publicDigest: partnerCodeDigest(publicCode), version: 1,
                    sellerActivatedAt: input.enabled ? new Date() : null,
                },
                select: sellerDetailSelect,
            });
            await tx.partnerAudit.create({
                data: { venueId, partnershipId: created.id, actorId: actor(req), action: "CREATE_SELLER", after: sellerAuditSnapshot(created) },
            });
            return created;
        });
        res.status(201).json(serializeSellerDetail(row));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.patch("/:sellerId", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        const input = parseSellerUpdate(req.body);
        const venueId = req.params.venueId;
        const id = req.params.sellerId;
        assertPartnerRate(true, input.rateBps);
        const row = await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
            await lockSellerLinkTree(tx, venueId, id);
            const existing = await tx.partnership.findFirst({
                where: { id, venueId },
                select: { ...sellerSelect, sellerAccountId: true, sellerActivatedAt: true, sellerManaged: true, linkTreeCode: true },
            });
            if (!existing) throw new PartnerAccessError("NOT_FOUND", "SELLER_NOT_FOUND", "Vendedor", "Vendedor indisponível.");
            if (existing.sellerAccountId && (existing.rateBps !== input.rateBps || (!existing.enabled && input.enabled))) {
                const agreement = await tx.sellerApplication.findFirst({
                    where: { linkedPartnershipId: id, status: "ACCEPTED" }, select: { id: true },
                });
                if (agreement) throw new PartnerAccessError("CONFLICT", "SELLER_AGREEMENT", "Vendedor", "A taxa acordada e a reativação só podem ser alteradas por uma nova proposta.");
            }
            if (input.email && await tx.partnership.findFirst({
                where: { venueId, id: { not: id }, sellerAccountId: { not: null }, sellerEmail: input.email },
                select: { id: true },
            })) throw new PartnerAccessError("CONFLICT", "SELLER_ACCOUNT_LINKED", "Vendedor", "Já há uma ficha vinculada a este e-mail.");
            assertSellerActivationEmail(input.enabled && !existing.enabled, input.email);
            await assertSupplier(tx, venueId, input.partnerContactId);
            const disabled = existing.enabled && !input.enabled;
            const revokeLinkTree = disabled && existing.linkTreeCode !== null;
            const now = new Date();
            let activatedAt: Date | null = existing.sellerActivatedAt;
            if (input.enabled && !activatedAt) {
                if (!existing.sellerManaged) activatedAt = now;
                else if (!existing.enabled) activatedAt = await firstSellerActivation(tx, venueId, id, now);
            }
            const result = await tx.partnership.updateMany({
                where: { id, venueId, version: input.expectedVersion },
                data: {
                    ...payoutData(input),
                    sellerManaged: true,
                    sellerActivatedAt: activatedAt ?? undefined,
                    version: { increment: 1 },
                    ...(disabled ? { revokedAt: now, accessVersion: { increment: 1 }, secretHash: null } : {}),
                    ...(input.enabled && !existing.enabled ? { revokedAt: null } : {}),
                    ...(revokeLinkTree ? { linkTreeCode: null, linkTreeDigest: null, linkTreeVersion: { increment: 1 } } : {}),
                },
            });
            if (result.count !== 1) throw new PartnerAccessError("CONFLICT", "STALE_VERSION", "Vendedor", "Atualize a ficha e tente de novo.");
            if (revokeLinkTree) await auditSellerLinkTree(tx, venueId, id, actor(req), false);
            if (disabled) {
                await tx.portalSession.updateMany({ where: { venueId, partnershipId: id, revokedAt: null }, data: { revokedAt: now } });
                await tx.sellerSession.updateMany({ where: { partnershipId: id, revokedAt: null }, data: { revokedAt: now } });
                await recordSellerNotice(tx, {
                    partnershipId: id,
                    venueId,
                    kind: "ACCESS_DISABLED",
                    sourceKey: `access:${id}:${input.expectedVersion + 1}`,
                });
            }
            const updated = await tx.partnership.findUniqueOrThrow({ where: { id }, select: sellerDetailSelect });
            await tx.partnerAudit.create({
                data: { venueId, partnershipId: id, actorId: actor(req), action: "UPDATE_SELLER",
                    before: sellerAuditSnapshot(existing),
                    after: sellerAuditSnapshot(updated) },
            });
            return updated;
        });
        res.json(serializeSellerDetail(row));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.get("/:sellerId/ledger", sellerAccess("ledger"), async (req, res) => {
    try {
        res.json(await readPartnerLedger(prisma, { ...settlementIdentity(req), ...ledgerQuerySchema.parse(req.query) }));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.post("/:sellerId/commissions/:commissionId/payments", sellerAccess("pay", { mutation: true }), async (req, res) => {
    try {
        const result = await recordPartnerPayment(prisma, {
            ...settlementIdentity(req),
            ...paymentBodySchema.parse(req.body),
            commissionId: req.params.commissionId,
            actorId: actor(req),
            idempotencyKey: settlementKey(req),
        });
        res.status(201).json(result);
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.post("/:sellerId/payments/:movementId/reversals", sellerAccess("correct", { mutation: true }), async (req, res) => {
    try {
        const result = await recordPartnerCorrection(prisma, {
            ...settlementIdentity(req),
            ...reversalBodySchema.parse(req.body),
            movementId: req.params.movementId,
            actorId: actor(req),
            idempotencyKey: settlementKey(req),
            authorized: true,
        });
        res.status(201).json(result);
    } catch (error) {
        sellerError(res, error);
    }
});

const sellerCredentials = new PartnerAccessService(new PrismaPartnerAccessRepository(prisma, { partnerWriteGate: false }));
const sellerPortalStore = new PrismaPortalStore(prisma);

sellerRoutes.get("/:sellerId/preview", sellerAccess("manage"), sellerAccess("ledger"), async (req, res) => {
    try {
        res.json(await previewSellerPortal(sellerPortalStore, {
            ...settlementIdentity(req), userId: actor(req), ...portalPageSchema.parse(req.query),
        }));
    } catch (error) {
        writePortalError(res, error);
    }
});

sellerRoutes.get("/:sellerId/access", sellerAccess("manage"), async (req, res) => {
    try {
        const card = await sellerCredentials.getSellerAccess(req.params.venueId, req.params.sellerId);
        res.json({ hasAccess: card.hasAccess, version: card.version });
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.post("/:sellerId/access", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        const body = issuePartnerAccessSchema.parse(req.body);
        res.status(201).json(await sellerCredentials.issueSeller({
            ...settlementIdentity(req), actorId: actor(req), rotate: body.rotate ?? false, expectedVersion: body.expectedVersion,
        }));
    } catch (error) {
        sellerError(res, error);
    }
});

sellerRoutes.delete("/:sellerId/access", sellerAccess("manage", { mutation: true }), async (req, res) => {
    try {
        const expectedVersion = readIfMatch(req.get("If-Match"));
        if (expectedVersion === null || !Number.isSafeInteger(expectedVersion)) {
            res.status(400).json({ message: "Informe a versão do acesso." });
            return;
        }
        await sellerCredentials.revokeSeller({ ...settlementIdentity(req), actorId: actor(req), expectedVersion });
        res.status(204).end();
    } catch (error) {
        sellerError(res, error);
    }
});
