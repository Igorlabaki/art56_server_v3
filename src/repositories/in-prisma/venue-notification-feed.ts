import { Notification, Prisma, PrismaClient } from "@prisma/client";
import { NotificationListSummaryCounts } from "../interface/notification-repository-interface";
import { ListNotificationRequestQuerySchema } from "../../zod/notification/list-notification-query-schema";

export type SellerApplicationNotification = Omit<Notification, "type"> & {
    type: "SELLER_APPLICATION";
    applicationId: string;
};

type FeedRow = Notification | SellerApplicationNotification;
type FeedQuery = Pick<ListNotificationRequestQuerySchema, "venueId" | "q" | "type" | "isRead" | "summary" | "sellerId"> & {
    userId: string;
    skip: number;
    take: number;
    now: Date;
};
type FeedAggregates = {
    total: bigint;
    unread: bigint;
    last1Day: bigint;
    last7Days: bigint;
    last30Days: bigint;
    previous1Day: bigint;
    previous7Days: bigint;
    previous30Days: bigint;
};

const day = 86_400_000;
const sellerNoticeTitle = Prisma.sql`CASE n.kind
    WHEN 'SUBMITTED' THEN 'Nova solicitação de vendedor'
    WHEN 'COUNTERED' THEN 'Contraproposta recebida'
    WHEN 'ACCEPTED' THEN 'Acordo concluído'
    WHEN 'DECLINED' THEN 'Proposta recusada'
    WHEN 'WITHDRAWN' THEN 'Proposta retirada'
    ELSE 'Atualização na solicitação de vendedor'
END`;

export class VenueNotificationFeed {
    constructor(private readonly db: PrismaClient) {}

    async list(query: FeedQuery): Promise<{ items: FeedRow[]; total: number; counts: NotificationListSummaryCounts | null }> {
        const sellerRows = Prisma.sql`
            SELECT n.id, n.venueId, NULL AS proposalId, NULL AS dateEventId, n.applicationId,
                CONCAT(${sellerNoticeTitle}, COALESCE(CONCAT(' · ', NULLIF(TRIM(a.displayName), '')), '')) AS content,
                'SELLER_APPLICATION' AS type, n.createdAt, (r.noticeId IS NOT NULL) AS isRead, 1 AS sourceRank,
                NULL AS sellerId
            FROM seller_application_notice n
            JOIN seller_application s ON s.id = n.applicationId AND s.venueId = n.venueId
            LEFT JOIN seller_account a ON a.id = s.sellerAccountId
            LEFT JOIN seller_application_notice_read r ON r.noticeId = n.id AND r.userId = ${query.userId}
            WHERE n.venueId = ${query.venueId} AND n.audience = 'VENUE'`;
        const normalRows = Prisma.sql`
            SELECT n.id, n.venueId, n.proposalId, n.dateEventId, NULL AS applicationId, n.content, n.type, n.createdAt, n.isRead, 0 AS sourceRank,
                ref.partnershipId AS sellerId
            FROM notification n
            LEFT JOIN referral ref ON ref.proposalId = n.proposalId AND ref.venueId = n.venueId
            WHERE n.venueId = ${query.venueId}
            ${query.type ? Prisma.sql`AND n.type = ${query.type}` : Prisma.empty}`;
        const sources = query.type === "SELLER_APPLICATION" ? sellerRows
            : query.type ? normalRows : Prisma.sql`${normalRows} UNION ALL ${sellerRows}`;
        const conditions = [
            // Use the same LIKE wildcard semantics as the existing Prisma contains filter.
            ...(query.q ? [Prisma.sql`feed.content LIKE ${`%${query.q}%`}`] : []),
            ...(query.isRead !== undefined ? [Prisma.sql`feed.isRead = ${query.isRead}`] : []),
            ...(query.sellerId ? [Prisma.sql`feed.sellerId = ${query.sellerId}`] : []),
        ];
        const filtered = Prisma.sql`FROM (${sources}) AS feed
            ${conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}` : Prisma.empty}`;
        const since = (days: number) => new Date(query.now.getTime() - days * day);
        const metrics = query.summary ? Prisma.sql`,
            COALESCE(SUM(isRead = 0), 0) AS unread,
            COALESCE(SUM(createdAt >= ${since(1)}), 0) AS last1Day,
            COALESCE(SUM(createdAt >= ${since(7)}), 0) AS last7Days,
            COALESCE(SUM(createdAt >= ${since(30)}), 0) AS last30Days,
            COALESCE(SUM(createdAt >= ${since(2)} AND createdAt < ${since(1)}), 0) AS previous1Day,
            COALESCE(SUM(createdAt >= ${since(14)} AND createdAt < ${since(7)}), 0) AS previous7Days,
            COALESCE(SUM(createdAt >= ${since(60)} AND createdAt < ${since(30)}), 0) AS previous30Days` : Prisma.empty;
        const [rows, [totals]] = await Promise.all([
            this.db.$queryRaw<FeedRow[]>`
                SELECT id, venueId, proposalId, dateEventId, applicationId, content, type, createdAt, isRead
                ${filtered}
                ORDER BY createdAt DESC, id DESC, sourceRank DESC
                LIMIT ${query.take} OFFSET ${query.skip}`,
            this.db.$queryRaw<FeedAggregates[]>`SELECT COUNT(*) AS total ${metrics} ${filtered}`,
        ]);
        const items = rows.map(row => ({ ...row, isRead: Boolean(row.isRead) }));
        const counts = query.summary ? {
            unread: Number(totals.unread),
            last1Day: Number(totals.last1Day),
            last7Days: Number(totals.last7Days),
            last30Days: Number(totals.last30Days),
            previous: {
                last1Day: Number(totals.previous1Day),
                last7Days: Number(totals.previous7Days),
                last30Days: Number(totals.previous30Days),
            },
        } : null;
        return { items, total: Number(totals.total), counts };
    }

    async markSellerNoticeRead(venueId: string, userId: string, noticeId: string): Promise<boolean> {
        const notice = await this.db.sellerApplicationNotice.findFirst({
            where: { id: noticeId, venueId, audience: "VENUE" },
            select: { id: true },
        });
        if (!notice) return false;
        await this.db.sellerApplicationNoticeRead.createMany({
            data: [{ noticeId: notice.id, userId }],
            skipDuplicates: true,
        });
        return true;
    }
}
