import { Notification } from "@prisma/client";
import { notificationDateAvailability, NotificationDateAvailability } from "../../../functions/notification-date-availability";
import { yearlyChange as periodChange } from "../../../functions/yearly-change";
import { NotificationListDbQuery, NotificationListSummary, NotificationListSummaryCounts, NotificationRepositoryInterface } from "../../../repositories/interface/notification-repository-interface";
import { ListNotificationRequestQuerySchema } from "../../../zod/notification/list-notification-query-schema";

const PAGE_SIZE = 10;
const UNPAGED_LIMIT = 25;

export type ListedNotification = Notification & {
  dateAvailability: NotificationDateAvailability | null;
};

type ListNotificationsResponse = {
  success: true;
  message: string;
  data: {
    notificationList: ListedNotification[];
    summary?: NotificationListSummary;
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
  constructor(private notificationRepository: NotificationRepositoryInterface) { }

  async execute(query: ListNotificationRequestQuerySchema): Promise<ListNotificationsResponse> {
    const paged = query.page !== undefined;
    const dbQuery: NotificationListDbQuery = {
      venueId: query.venueId,
      q: query.q,
      type: query.type,
      isRead: query.isRead,
      skip: paged ? (query.page! - 1) * PAGE_SIZE : 0,
      take: paged ? PAGE_SIZE : UNPAGED_LIMIT,
    };
    const summaryQuery: NotificationListDbQuery = {
      venueId: dbQuery.venueId,
      q: dbQuery.q,
      type: dbQuery.type,
      isRead: dbQuery.isRead,
      now: new Date(),
    };

    const [{ items, total }, counts] = await Promise.all([
      this.notificationRepository.list(dbQuery),
      query.summary ? this.notificationRepository.summarize(summaryQuery) : Promise.resolve(null),
    ]);
    const summary = counts ? withChange(counts) : null;
    const notificationList = await this.withDateAvailability(query.venueId, items);

    const body: ListNotificationsResponse = {
      success: true,
      message: `Lista de notificationos com ${items.length} items`,
      data: {
        notificationList,
        ...(summary ? { summary } : {}),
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

  private async withDateAvailability(venueId: string, items: Notification[]): Promise<ListedNotification[]> {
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
}

export { ListNotificationsUseCase };
