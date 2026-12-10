import { Prisma } from "@prisma/client";
import { Request, Router } from "express";
import { ZodError } from "zod";
import { partnerPublicCode } from "../functions/partner-credential";
import { partnerCodeDigest } from "../functions/partner-link";
import { createOriginLimiter, OriginLimiter } from "../functions/public-surface-limit";
import { venuePublicKeyWhere } from "../functions/venue-public-key";
import prisma from "../services/prisma-client";
import { parseSellerPublicSignup, sellerAuditSnapshot } from "../zod/sellers";

const CREATED = "Cadastro realizado.";
const INVALID = "Confira os dados do vendedor.";
const MISSING = "Espaço indisponível.";
const DUPLICATE = "Já existe um cadastro com estes dados.";
const LIMITED = "Muitas tentativas. Tente de novo em instantes.";
const FAILED = "Não foi possível concluir a operação.";

type PublicSellerDb = {
    venue: {
        findFirst(args: Prisma.VenueFindFirstArgs): Promise<{ id: string } | null>;
    };
    $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
};

function clientIp(req: Request): string {
    const forwarded = req.headers["x-forwarded-for"];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const first = raw?.split(",")[0]?.trim();
    return first || req.ip || "unknown";
}

export function logPublicSellerOutcome(entry: { venueId: string | null; status: number; outcome: string }): void {
    console.info(JSON.stringify({ event: "seller_public_signup", ...entry }));
}

export function sellerPublicRoutes(options: { limiter?: OriginLimiter; db?: PublicSellerDb } = {}): Router {
    const limiter = options.limiter ?? createOriginLimiter(5, 60_000);
    const db = (options.db ?? prisma) as PublicSellerDb;
    const router = Router({ mergeParams: true });

    router.post("/", async (req, res) => {
        if (!limiter.allow(clientIp(req))) {
            logPublicSellerOutcome({ venueId: null, status: 429, outcome: "limited" });
            res.status(429).json({ message: LIMITED });
            return;
        }
        try {
            const input = parseSellerPublicSignup(req.body);
            const venueKey = (req.params as { venueKey?: string }).venueKey ?? "";
            const venue = await db.venue.findFirst({
                where: venuePublicKeyWhere(venueKey),
                select: { id: true },
            });
            if (!venue) {
                logPublicSellerOutcome({ venueId: null, status: 404, outcome: "missing_venue" });
                res.status(404).json({ message: MISSING });
                return;
            }
            const created = await db.$transaction(async (tx) => {
                const existing = await tx.partnership.findFirst({
                    where: {
                        venueId: venue.id,
                        OR: [
                            { sellerWhatsapp: input.whatsapp },
                            { sellerDocument: input.document },
                        ],
                    },
                    select: { id: true },
                });
                if (existing) return null;
                const publicCode = partnerPublicCode();
                const row = await tx.partnership.create({
                    data: {
                        venueId: venue.id,
                        sellerName: input.name,
                        sellerLegalName: input.legalName,
                        sellerWhatsapp: input.whatsapp,
                        sellerEmail: input.email,
                        sellerPix: input.pix,
                        sellerDocument: input.document,
                        sellerHolderName: input.holderName,
                        contactId: null,
                        enabled: false,
                        rateBps: null,
                        sellerManaged: true,
                        publicCode,
                        publicDigest: partnerCodeDigest(publicCode),
                        version: 1,
                    },
                    select: { id: true, enabled: true, rateBps: true, contactId: true },
                });
                await tx.partnerAudit.create({
                    data: {
                        venueId: venue.id,
                        partnershipId: row.id,
                        actorId: null,
                        systemOrigin: true,
                        action: "CREATE_SELLER",
                        after: sellerAuditSnapshot(row),
                    },
                });
                return row;
            });
            if (!created) {
                logPublicSellerOutcome({ venueId: venue.id, status: 409, outcome: "duplicate" });
                res.status(409).json({ message: DUPLICATE });
                return;
            }
            logPublicSellerOutcome({ venueId: venue.id, status: 201, outcome: "created" });
            res.status(201).json({ message: CREATED });
        } catch (error) {
            if (error instanceof ZodError) {
                logPublicSellerOutcome({ venueId: null, status: 400, outcome: "invalid" });
                res.status(400).json({ message: INVALID });
                return;
            }
            logPublicSellerOutcome({ venueId: null, status: 500, outcome: "error" });
            res.status(500).json({ message: FAILED });
        }
    });

    return router;
}
