import { DateEventType, Notification, NotificationType } from "@prisma/client";
import { CreateNotificationRequestParams } from "../../zod/notification/create-notification-params-schema";
import { DeleteNotificationRequestParamSchema } from "../../zod/notification/delete-notification-param-schema";
import { GetByidNotificationRequestParamSchema } from "../../zod/notification/get-by-id-notification-param-schema";

export interface NotificationListDbQuery {
  venueId: string;
  q?: string;
  type?: NotificationType;
  isRead?: boolean;
  sellerId?: string;
  skip?: number;
  take?: number;
  now?: Date;
}

export interface NotificationProposalReferrer {
  proposalId: string;
  partnerLabel: string;
  partnershipId: string;
}

export interface NotificationSellerOption {
  sellerId: string;
  name: string;
}

type NotificationPeriodCounts<T> = {
  last1Day: T;
  last7Days: T;
  last30Days: T;
};

export interface NotificationListSummaryCounts extends NotificationPeriodCounts<number> {
  unread: number;
  /** Janela anterior de mesmo tamanho: 1, 7 e 30 dias rolantes. */
  previous: NotificationPeriodCounts<number>;
}

export interface NotificationListSummary extends NotificationPeriodCounts<number> {
  unread: number;
  /** Percentual inteiro contra a janela anterior; `null` quando a janela anterior e 0. */
  change: NotificationPeriodCounts<number | null>;
}

export interface NotificationProposalDate {
  id: string;
  startDate: Date;
  endDate: Date;
}

export interface NotificationAgendaEvent {
  venueId: string;
  proposalId: string | null;
  type: DateEventType;
  startDate: Date;
  endDate: Date;
}

export interface NotificationRepositoryInterface {
  create: (params: CreateNotificationRequestParams) => Promise<Notification | null>
  list: (params: NotificationListDbQuery) => Promise<{ items: Notification[]; total: number }>
  proposalDateContext: (venueId: string, proposalIds: string[]) => Promise<{
    proposals: NotificationProposalDate[];
    events: NotificationAgendaEvent[];
  }>
  proposalReferrers: (venueId: string, proposalIds: string[]) => Promise<NotificationProposalReferrer[]>
  referralSellers: (venueId: string) => Promise<NotificationSellerOption[]>
  summarize: (params: NotificationListDbQuery) => Promise<NotificationListSummaryCounts>
  markUnreadAsRead: (params: { venueId: string; proposalId?: string; sellerRead?: { userId: string; cutoff: Date } }) => Promise<number>
  delete: (params: DeleteNotificationRequestParamSchema) => Promise<Notification | null>
  getById: (params: GetByidNotificationRequestParamSchema) => Promise<Notification | null>
}
