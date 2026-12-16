import { Notification } from "@prisma/client";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { notificationDateAvailability, NotificationDateAvailability } from "../../../functions/notification-date-availability";
import { PARTNER_DENIED } from "../../../functions/partner-permissions";
import { yearlyChange as periodChange } from "../../../functions/yearly-change";
import { NotificationListDbQuery, NotificationListSummary, NotificationListSummaryCounts, NotificationProposalReferrer, NotificationRepositoryInterface, NotificationSellerOption } from "../../../repositories/interface/notification-repository-interface";
import { ListNotificationRequestQuerySchema } from "../../../zod/notification/list-notification-query-schema";
import type { SellerApplicationNotification, VenueNotificationFeed } from "../../../repositories/in-prisma/venue-notification-feed";

const PAGE_SIZE = 10;
const UNPAGED_LIMIT = 25;

type FeedItem = Notification | SellerApplicationNotification;
export type NotificationReferrer = { name: string; sellerId: string };
export type ListedNotification = FeedItem & {
  dateAvailability: NotificationDateAvailability | null;
  referrer?: NotificationReferrer;
};
export type ListNotificationAccess = { includeOrigin?: boolean };

type ListNotificationsResponse = {
  success: true;
  message: string;
  data: {
    notificationList: ListedNotification[];
    summary?: NotificationListSummary;
    sellerOptions?: NotificationSellerOption[];
  };
  count: number;
  type: "List";
  pagination?: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
};

function withChange({ previous, ...counts }: NotificationListSummaryCounts): NotificationListSummary {
  return {
    ...counts,
    change: {
      last1Day: periodChange(counts.last1Day, previous.last1Day),
      last7Days: periodChange(counts.last7Days, previous.last7Days),
      last30Days: periodChange(counts.last30Days, previous.last30Days),
    },
  };
}

class ListNotificationsUseCase {
  constructor(
    private notificationRepository: NotificationRepositoryInterface,
    private feed?: Pick<VenueNotificationFeed, "list">,
  ) { }

  async execute(query: ListNotificationRequestQuerySchema, sellerUserId?: string, access: ListNotificationAccess = {}): Promise<ListNotificationsResponse> {
    const includeOrigin = access.includeOrigin === true;
    if (query.sellerId && !includeOrigin) throw new HttpForbiddenError(PARTNER_DENIED);
    const paged = query.page !== undefined;
    const skip = paged ? (query.page! - 1) * PAGE_SIZE : 0;
    const take = paged ? PAGE_SIZE : UNPAGED_LIMIT;
    const { items, total, counts } = query.includeSellerApplications && sellerUserId && this.feed
      ? await this.feed.list({ ...query, userId: sellerUserId, skip, take, now: new Date() })
      : await this.listCommon(query, skip, take);
    const summary = counts ? withChange(counts) : null;
    const dated = await this.withDateAvailability(query.venueId, items);
    const notificationList = await this.withReferrer(query.venueId, dated, includeOrigin);
    const sellerOptions = includeOrigin && query.sellers ? await this.sellerOptions(query.venueId) : undefined;

    const body: ListNotificationsResponse = {
      success: true,
      message: `Lista de notificationos com ${items.length} items`,
      data: {
        notificationList,
        ...(summary ? { summary } : {}),
        ...(sellerOptions ? { sellerOptions } : {}),
      },
      count: items.length,
      type: "List",
    };

    if (!paged) return body;

    return {
      ...body,
      pagination: {
        page: query.page!,
        pageSize: PAGE_SIZE,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / PAGE_SIZE),
      },
    };
  }

  private async listCommon(query: ListNotificationRequestQuerySchema, skip: number, take: number) {
    if (query.type === "SELLER_APPLICATION") {
      return {
        items: [],
        total: 0,
        counts: query.summary ? { unread: 0, last1Day: 0, last7Days: 0, last30Days: 0,
          previous: { last1Day: 0, last7Days: 0, last30Days: 0 } } : null,
      };
    }
    const dbQuery: NotificationListDbQuery = {
      venueId: query.venueId,
      q: query.q,
      type: query.type,
      isRead: query.isRead,
      sellerId: query.sellerId,
      skip,
      take,
    };
    const summaryQuery: NotificationListDbQuery = {
      venueId: dbQuery.venueId,
      q: dbQuery.q,
      type: dbQuery.type,
      isRead: dbQuery.isRead,
      sellerId: dbQuery.sellerId,
      now: new Date(),
    };

    const [{ items, total }, counts] = await Promise.all([
      this.notificationRepository.list(dbQuery),
      query.summary ? this.notificationRepository.summarize(summaryQuery) : Promise.resolve(null),
    ]);
    return { items, total, counts };
  }

  private async withDateAvailability(venueId: string, items: FeedItem[]): Promise<ListedNotification[]> {
    const proposalIds = items
      .filter((item) => item.type === "PROPOSAL" && item.proposalId)
      .map((item) => item.proposalId as string);
    let context: Awaited<ReturnType<NotificationRepositoryInterface["proposalDateContext"]>> | null = null;
    if (proposalIds.length) {
      try {
        context = await this.notificationRepository.proposalDateContext(venueId, proposalIds);
      } catch {
        context = null;
      }
    }
    const proposals = new Map(context?.proposals.map((proposal) => [proposal.id, proposal]) ?? []);
    return items.map((item) => ({
      ...item,
      dateAvailability: context && item.type === "PROPOSAL" && item.proposalId
        ? notificationDateAvailability(proposals.get(item.proposalId), context.events, venueId)
        : null,
    }));
  }

  private async withReferrer(venueId: string, items: ListedNotification[], includeOrigin: boolean): Promise<ListedNotification[]> {
    if (!includeOrigin) return items;
    const proposalIds = items
      .filter((item) => item.type !== "SELLER_APPLICATION" && item.proposalId)
      .map((item) => item.proposalId as string);
    let rows: NotificationProposalReferrer[] = [];
    if (proposalIds.length) {
      try {
        rows = await this.notificationRepository.proposalReferrers(venueId, proposalIds);
      } catch {
        rows = [];
      }
    }
    const byProposal = new Map(rows.flatMap((row) => {
      const name = row.partnerLabel.trim();
      return name ? [[row.proposalId, { name, sellerId: row.partnershipId }] as const] : [];
    }));
    return items.map((item) => {
      const referrer = item.type !== "SELLER_APPLICATION" && item.proposalId ? byProposal.get(item.proposalId) : undefined;
      return referrer ? { ...item, referrer } : item;
    });
  }

  private async sellerOptions(venueId: string): Promise<NotificationSellerOption[]> {
    try {
      return await this.notificationRepository.referralSellers(venueId);
    } catch {
      return [];
    }
  }
}

export { ListNotificationsUseCase };
