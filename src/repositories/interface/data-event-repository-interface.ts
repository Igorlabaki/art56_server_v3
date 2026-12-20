import { DateEvent, DateEventType } from "@prisma/client";
import { CreateDateEventDbSchema } from "../../zod/dataEvent/create-date-event-db-schema";
import { ListDateEventRequestQuerySchema } from "../../zod/dataEvent/list-date-event-query-schema";
import { UpdateDateEventDbSchema } from "../../zod/dataEvent/update-date-event-db-schema";

export interface ItemListDataEventResponse {
  id: string;
  name: string;
  images: { imageUrl: string; }[]
} 

export interface ValidateDateParam {
  venueId: string;
  endDate: string | Date;
  startDate: string | Date;
  dataeEventId?: string | undefined;
}

export interface OccupancyRowsQuery {
  venueId: string;
  types: DateEventType[];
  range: { gte: Date; lt: Date };
}

export interface OccupancyReportRow {
  type: DateEventType;
  startDate: Date;
  endDate: Date;
}

export interface VisitStudyVisitsQuery {
  venueId: string;
  range: { gte: Date; lt: Date };
}

export interface VisitStudyVisitRow {
  proposalId: string | null;
  startDate: Date;
}

export interface DateEventListDetails {
  viewerUserId: string;
  canViewProposal: boolean;
  canViewPersonalInfo: boolean;
  canMessage: boolean;
  canEditProposalDates: boolean;
}

export type ConfirmedAgendaService = { serviceId: string; name: string };
export type DateEventListItem = DateEvent & { myConfirmedServices?: ConfirmedAgendaService[] };

export interface DateEventRepositoryInterface {
  delete: (params: string) => Promise<DateEvent | null>
  getById: (params: string) => Promise<DateEvent | null>
  update: (params: UpdateDateEventDbSchema) => Promise<DateEvent | null> 
  create: (params: CreateDateEventDbSchema) => Promise<DateEvent | null>
  checkAvailability: (reference: ValidateDateParam) => Promise<DateEvent | null>;
  list: (query: ListDateEventRequestQuerySchema, details?: DateEventListDetails) => Promise<DateEventListItem[] | null>
  occupancyRows: (query: OccupancyRowsQuery) => Promise<OccupancyReportRow[]>
  visitStudyVisits: (query: VisitStudyVisitsQuery) => Promise<VisitStudyVisitRow[]>
}
