import { PrismaClient } from "@prisma/client";
import { sellerNoticeReferralId, SellerNoticeRow } from "../../use-cases/sellers/seller-notice";
import { toPortalItem } from "../../use-cases/partners/portal";
import { PrismaPortalStore } from "./partner-portal-in-prisma-repository";

export class PrismaSellerNoticeStore {
    constructor(private prisma: PrismaClient) {}

    async list(partnershipId: string): Promise<SellerNoticeRow[]> {
        const rows = await this.prisma.sellerNotice.findMany({
            where: { partnershipId },
            orderBy: { createdAt: "desc" },
        });
        return rows.map((row) => ({
            id: row.id,
            partnershipId: row.partnershipId,
            venueId: row.venueId,
            kind: row.kind,
            sourceKey: row.sourceKey,
            createdAt: row.createdAt.toISOString(),
            readAt: row.readAt?.toISOString() ?? null,
        }));
    }

    async markRead(partnershipId: string, ids: string[] | "all", at: string): Promise<void> {
        if (ids !== "all" && ids.length === 0) return;
        await this.prisma.sellerNotice.updateMany({
            where: { partnershipId, id: ids === "all" ? undefined : { in: ids }, readAt: null },
            data: { readAt: new Date(at) },
        });
    }

    async proposal(partnershipId: string, noticeId: string) {
        const notice = await this.prisma.sellerNotice.findFirst({
            where: { id: noticeId, partnershipId },
            select: { kind: true, sourceKey: true },
        });
        const referralId = notice && sellerNoticeReferralId(notice);
        if (!referralId) return null;
        const [order] = await new PrismaPortalStore(this.prisma).listOrders(partnershipId, referralId);
        return order ? toPortalItem(order) : null;
    }
}
