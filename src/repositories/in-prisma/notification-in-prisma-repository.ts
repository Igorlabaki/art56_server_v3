import { Prisma, PrismaClient, Notification, NotificationType } from "@prisma/client";
import { NotificationListDbQuery, NotificationListSummaryCounts, NotificationRepositoryInterface } from "../interface/notification-repository-interface";
import { CreateNotificationRequestParams } from "../../zod/notification/create-notification-params-schema";
import { DeleteNotificationRequestParamSchema } from "../../zod/notification/delete-notification-param-schema";
import { GetByidNotificationRequestParamSchema } from "../../zod/notification/get-by-id-notification-param-schema";

const DAY_MS = 24 * 60 * 60 * 1000;

export function notificationListWhere(query: NotificationListDbQuery): Prisma.NotificationWhereInput {
  return {
    venueId: query.venueId,
    ...(query.q ? { content: { contains: query.q } } : {}),
    ...(query.type ? { type: query.type } : {}),
    ...(query.isRead !== undefined ? { isRead: query.isRead } : {}),
    ...(query.sellerId
      ? { proposal: { is: { referral: { is: { venueId: query.venueId, partnershipId: query.sellerId } } } } }
      : {}),
  };
}

function intersectWhere(
  base: Prisma.NotificationWhereInput,
  extra: { isRead?: boolean; type?: NotificationType },
): Prisma.NotificationWhereInput | null {
  if (extra.isRead !== undefined && base.isRead !== undefined && extra.isRead !== base.isRead) return null;
  if (extra.type !== undefined && base.type !== undefined && extra.type !== base.type) return null;
  return { ...base, ...extra };
}

export function notificationSummaryWheres(query: NotificationListDbQuery, now: Date) {
  const base = notificationListWhere(query);
  const since1 = new Date(now.getTime() - DAY_MS);
  const since2 = new Date(now.getTime() - 2 * DAY_MS);
  const since7 = new Date(now.getTime() - 7 * DAY_MS);
  const since14 = new Date(now.getTime() - 14 * DAY_MS);
  const since30 = new Date(now.getTime() - 30 * DAY_MS);
  const since60 = new Date(now.getTime() - 60 * DAY_MS);
  return {
    unread: intersectWhere(base, { isRead: false }),
    last1Day: { ...base, createdAt: { gte: since1 } },
    last7Days: { ...base, createdAt: { gte: since7 } },
    last30Days: { ...base, createdAt: { gte: since30 } },
    previous: {
      last1Day: { ...base, createdAt: { gte: since2, lt: since1 } },
      last7Days: { ...base, createdAt: { gte: since14, lt: since7 } },
      last30Days: { ...base, createdAt: { gte: since60, lt: since30 } },
    },
  };
}
export class PrismaNotificationRepository implements NotificationRepositoryInterface {

  constructor(private readonly prisma: PrismaClient) { }

  async create(params: CreateNotificationRequestParams): Promise<Notification | null> {
    const { dataEventId, proposalId, venueId, ...rest } = params
    return await this.prisma.notification.create({
      data: {
        ...(dataEventId && {
          dateEvent: {
            connect: {
              id: dataEventId
            }
          }
        }),
        ...(proposalId && {
          proposal: {
            connect: {
              id: proposalId
            }
          }
        }),
        venue: {
          connect: {
            id: venueId
          }
        },
        ...rest
      },
    })
  }

  async getById(reference: GetByidNotificationRequestParamSchema): Promise<Notification | null> {
    return await this.prisma.notification.findFirst({
      where: {
        id: reference.notificationId
      }
    })
  }

  async delete(reference: DeleteNotificationRequestParamSchema): Promise<Notification | null> {
    return await this.prisma.notification.delete({
      where: {
        id: reference.notificationId
      }
    })
  }

  async proposalDateContext(venueId: string, proposalIds: string[]) {
    const ids = [...new Set(proposalIds)];
    if (!ids.length) return { proposals: [], events: [] };
    const proposals = await this.prisma.proposal.findMany({
      where: { venueId, id: { in: ids } },
      select: { id: true, startDate: true, endDate: true },
    });
    const ranged = proposals.filter((proposal) => proposal.startDate < proposal.endDate);
    if (!ranged.length) return { proposals, events: [] };
    const minStart = new Date(Math.min(...ranged.map((proposal) => proposal.startDate.getTime())));
    const maxEnd = new Date(Math.max(...ranged.map((proposal) => proposal.endDate.getTime())));
    const events = await this.prisma.dateEvent.findMany({
      where: {
        venueId,
        startDate: { lt: maxEnd },
        endDate: { gt: minStart },
      },
      select: { venueId: true, proposalId: true, type: true, startDate: true, endDate: true },
    });
    return { proposals, events };
  }

  async proposalReferrers(venueId: string, proposalIds: string[]) {
    const ids = [...new Set(proposalIds)];
    if (!ids.length) return [];
    return this.prisma.referral.findMany({
      where: { venueId, proposalId: { in: ids } },
      select: { proposalId: true, partnerLabel: true, partnershipId: true },
    });
  }

  async referralSellers(venueId: string) {
    const rows = await this.prisma.referral.groupBy({
      by: ["partnershipId"],
      where: { venueId },
      _max: { partnerLabel: true },
    });
    return rows.flatMap((row) => {
      const name = row._max.partnerLabel?.trim();
      return name ? [{ sellerId: row.partnershipId, name }] : [];
    }).sort((left, right) => left.name.localeCompare(right.name, "pt-BR") || left.sellerId.localeCompare(right.sellerId));
  }

  async list(query: NotificationListDbQuery): Promise<{ items: Notification[]; total: number }> {
    const where = notificationListWhere(query);
    const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];
    const [total, items] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy,
        skip: query.skip ?? 0,
        take: query.take,
      }),
    ]);
    return { items, total };
  }

  async summarize(query: NotificationListDbQuery): Promise<NotificationListSummaryCounts> {
    const wheres = notificationSummaryWheres(query, query.now ?? new Date());
    const countOrZero = (where: Prisma.NotificationWhereInput | null) =>
      where ? this.prisma.notification.count({ where }) : Promise.resolve(0);
    const [unread, last1Day, last7Days, last30Days, previous1Day, previous7Days, previous30Days] = await Promise.all([
      countOrZero(wheres.unread),
      countOrZero(wheres.last1Day),
      countOrZero(wheres.last7Days),
      countOrZero(wheres.last30Days),
      countOrZero(wheres.previous.last1Day),
      countOrZero(wheres.previous.last7Days),
      countOrZero(wheres.previous.last30Days),
    ]);
    return {
      unread,
      last1Day,
      last7Days,
      last30Days,
      previous: { last1Day: previous1Day, last7Days: previous7Days, last30Days: previous30Days },
    };
  }

  async markUnreadAsRead(params: Parameters<NotificationRepositoryInterface["markUnreadAsRead"]>[0]): Promise<number> {
    const writeCommon = this.prisma.notification.updateMany({
      where: {
        venueId: params.venueId,
        isRead: false,
        ...(params.proposalId ? { proposalId: params.proposalId } : {}),
      },
      data: { isRead: true },
    });
    if (!params.sellerRead) return (await writeCommon).count;
    const { userId, cutoff } = params.sellerRead;
    const [common, commercial] = await this.prisma.$transaction([
      writeCommon,
      this.prisma.$executeRaw`
        INSERT IGNORE INTO seller_application_notice_read (noticeId, userId, readAt)
        SELECT n.id, ${userId}, CURRENT_TIMESTAMP(3)
        FROM seller_application_notice n
        JOIN seller_application s ON s.id = n.applicationId AND s.venueId = n.venueId
        LEFT JOIN seller_application_notice_read r ON r.noticeId = n.id AND r.userId = ${userId}
        WHERE n.venueId = ${params.venueId} AND n.audience = 'VENUE' AND n.createdAt <= ${cutoff}
          AND r.noticeId IS NULL`,
    ]);
    return common.count + commercial;
  }
}
