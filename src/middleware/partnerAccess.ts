import { NextFunction, Request, Response } from "express";
import { partnerAccessEnabled, partnerWritesEnabled } from "../functions/partner-activation";
import {
    PARTNER_DENIED,
    PartnerOperation,
    partnerOperationAllowed,
    SellerOperation,
    sellerOperationAllowed,
} from "../functions/partner-permissions";
import prismaClient from "../services/prisma-client";
import { AuthenticatedRequest } from "../types/authenticated-request";

const WRITE_OPS = new Set<PartnerOperation>(["manage", "pay", "correct"]);

type PartnerAuthDb = {
    venue: {
        findUnique(args: unknown): Promise<{ organizationId: string } | null>;
    };
    userVenuePermission: {
        findFirst(args: unknown): Promise<{ permissions: string } | null>;
    };
};

export async function loadVenuePermissionCsv(
    userId: string | undefined,
    venueId: string | undefined,
    db: PartnerAuthDb = prismaClient,
): Promise<string | null> {
    if (!userId || !venueId) return null;
    const venue = await db.venue.findUnique({
        where: { id: venueId },
        select: { organizationId: true },
    });
    if (!venue) return null;
    const row = await db.userVenuePermission.findFirst({
        where: {
            venueId,
            userOrganization: { organizationId: venue.organizationId, userId },
        },
        select: { permissions: true },
    });
    return row?.permissions ?? null;
}

export async function canReadVenueSellerNotices(userId: string, venueId: string): Promise<boolean> {
    return sellerOperationAllowed(await loadVenuePermissionCsv(userId, venueId) ?? "", "read");
}

export async function partnerOriginAccess(
    userId: string | undefined,
    venueId: string,
    db: PartnerAuthDb = prismaClient,
): Promise<{ includeOrigin: boolean; includeRate: boolean }> {
    const csv = await loadVenuePermissionCsv(userId, venueId, db);
    if (!csv) return { includeOrigin: false, includeRate: false };
    const partners = partnerAccessEnabled();
    return {
        includeOrigin: (partners && partnerOperationAllowed(csv, "origin"))
            || sellerOperationAllowed(csv, "origin"),
        includeRate: (partners && partnerOperationAllowed(csv, "pay"))
            || sellerOperationAllowed(csv, "ledger"),
    };
}

export function sellerAccess(operation: SellerOperation, options: { mutation?: boolean; db?: PartnerAuthDb } = {}) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const userId = (req as AuthenticatedRequest).user?.id;
        const venueId = req.params.venueId;
        if (!userId) {
            res.status(401).json({ message: "Token inválido ou ausente." });
            return;
        }
        try {
            const csv = await loadVenuePermissionCsv(userId, venueId, options.db);
            if (!csv || !sellerOperationAllowed(csv, operation)) {
                res.status(403).json({ message: PARTNER_DENIED });
                return;
            }
            next();
        } catch (error) {
            next(error);
        }
    };
}

export function partnerAccess(operation: PartnerOperation, db: PartnerAuthDb = prismaClient) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const userId = (req as AuthenticatedRequest).user?.id;
        if (!userId) {
            res.status(401).json({ title: "Unauthorized", message: "Token inválido ou ausente." });
            return;
        }
        if (!partnerAccessEnabled()) {
            res.status(403).json({ message: PARTNER_DENIED });
            return;
        }
        const csv = await loadVenuePermissionCsv(userId, req.params.venueId, db);
        if (!csv || !partnerOperationAllowed(csv, operation)) {
            res.status(403).json({ message: PARTNER_DENIED });
            return;
        }
        if (WRITE_OPS.has(operation) && !partnerWritesEnabled()) {
            res.status(403).json({ message: PARTNER_DENIED });
            return;
        }
        next();
    };
}
