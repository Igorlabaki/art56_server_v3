import { Prisma, PrismaClient } from "@prisma/client";
import { partnerPublicCode } from "../../functions/partner-credential";
import { partnerCodeDigest } from "../../functions/partner-link";
import { PORTAL_PLATFORM_HOST } from "../partners/portal";
import { resolveLinkTreeSnapshot, sellerLinkTreeEnabled, sellerReferralSnapshot } from "../partners/attribute";

const linkTreeSelect = {
    id: true, venueId: true, contactId: true, sellerName: true, sellerManaged: true,
    enabled: true, revokedAt: true, rateBps: true, version: true, linkTreeCode: true,
    contact: { select: { name: true, type: true, venueId: true } },
    venue: { select: {
        name: true,
        sellerRecruitment: { select: { linkTreeEnabled: true } },
        domains: { where: { status: "ACTIVE" }, orderBy: { activatedAt: "desc" }, take: 1, select: { hostname: true } },
    } },
} satisfies Prisma.PartnershipSelect;

type LinkTreeSeller = Prisma.PartnershipGetPayload<{ select: typeof linkTreeSelect }>;

function canShareLinkTree(row: LinkTreeSeller | null): row is LinkTreeSeller {
    return Boolean(row?.venue.sellerRecruitment?.linkTreeEnabled && row.sellerManaged &&
        !row.revokedAt && sellerReferralSnapshot(row, row.venueId));
}

function publicLinkTreeUrl(name: string, host: string | undefined, page: "links" | "formulario", code?: string) {
    const path = host ? `/${page}` : `/espaco/${encodeURIComponent(name)}/${page}`;
    const url = new URL(path, `https://${host ?? PORTAL_PLATFORM_HOST}`);
    if (code) url.searchParams.set("indicacaoLinktree", code);
    return url.toString();
}

export async function sellerLinkTreeBudgetHref(db: PrismaClient, venue: { id: string; name: string }, code: string) {
    const [snapshot, domain] = await Promise.all([
        resolveLinkTreeSnapshot(db, venue.id, code),
        db.venueDomain.findFirst({
            where: { venueId: venue.id, status: "ACTIVE" },
            orderBy: { activatedAt: "desc" },
            select: { hostname: true },
        }),
    ]);
    return {
        href: publicLinkTreeUrl(venue.name, domain?.hostname, "formulario", snapshot ? code : undefined),
        attributed: Boolean(snapshot),
    };
}

export async function lockSellerLinkTree(tx: Prisma.TransactionClient, venueId: string, sellerId: string) {
    await tx.$queryRaw`SELECT id FROM partnership WHERE id = ${sellerId} AND venueId = ${venueId} FOR UPDATE`;
}

export async function sellerLinkTreeUrl(db: PrismaClient, sellerId: string): Promise<string | null> {
    const where = { id: sellerId };
    const seller = await db.partnership.findUnique({ where, select: linkTreeSelect });
    if (!canShareLinkTree(seller)) return null;
    const code = seller.linkTreeCode ?? await db.$transaction(async (tx) => {
        if (!await sellerLinkTreeEnabled(tx, seller.venueId, true)) return null;
        await lockSellerLinkTree(tx, seller.venueId, sellerId);
        const current = await tx.partnership.findUnique({ where, select: linkTreeSelect });
        if (!canShareLinkTree(current)) return null;
        if (current.linkTreeCode) return current.linkTreeCode;

        const newCode = partnerPublicCode();
        await tx.partnership.update({ where, data: { linkTreeCode: newCode, linkTreeDigest: partnerCodeDigest(newCode) } });
        return newCode;
    });
    return code ? publicLinkTreeUrl(seller.venue.name, seller.venue.domains[0]?.hostname, "links", code) : null;
}

export async function auditSellerLinkTree(
    tx: Prisma.TransactionClient, venueId: string, sellerId: string, actorId: string, enabled: boolean,
) {
    await tx.partnerAudit.create({
        data: {
            venueId, partnershipId: sellerId, actorId, action: enabled ? "ENABLE_SELLER_LINK_TREE" : "REVOKE_SELLER_LINK_TREE",
            before: { enabled: !enabled }, after: { enabled },
        },
    });
}

