import { Person, Payment, Proposal, Service } from "@prisma/client";
import { ResolvedVenueLink, VenueLinkRow } from "../../functions/venue-link";
import { ServiceQuoteLine } from "../../functions/quote-service-lines";
import type { RentalPricingSnapshot } from "../../use-cases/proposal/rental-pricing";
import { EventCategory, EventCategoryCount } from "../../functions/event-category";
import { MonthlyAverageProposal } from "../../functions/monthly-average-by-years";
import { UpdateProposalInDbParam } from "../../zod/proposal/update-proposal-in-db-params-schema";
import { GetTrafficCountVenueDbSchema } from "../../zod/venue/get-venue-traffic-count-db-schema";
import { GetVenueAnalysisByMonthDbSchema } from "../../zod/venue/get-venue-analysis-by-month-db-schema";
import { UpdatePersonalInfoProposalSchema } from "../../zod/proposal/update-personal-info-proposal-params-schema";

export interface CreateProposalInDbParams {
  completeClientName: string
  endDate: Date
  guestNumber: number
  startDate: Date
  venueId: string
  email: string | null
  whatsapp: string
  basePrice: number
  type: ProposalType
  eventCategory?: EventCategory | null
  rentalCategoryId?: string
  rentalPricing?: RentalPricingSnapshot
  serviceIds?: string[] | []
  serviceLines?: ServiceQuoteLine[]
  description: string
  totalAmount: number
  extraHourPriceCents?: number | null
  extraHourCourtesyQuantity?: number
  exemptGuestCount?: number
  halfGuestCount?: number
  discountPercent?: number
  discountAmount?: number
  knowsVenue: boolean
  extraHoursQty: number
  extraHourPrice: number
  trafficSource: TrafficSource
  referralCode?: string
  linkTreeReferralCode?: string
  submissionKey?: string
  attributionRequestHash?: Buffer
}

export type ProposalWithRelations = Proposal & {
  optionSet?: { publishedRevision: number; selectedOptionId: string | null; draftOptionCount?: number } | null;
  payments: Payment[]; 
  personList: Person[];
  proposalServices?: (Pick<import("@prisma/client").ProposalService, "serviceId" | "unitPrice" | "pricingType" | "negotiatedPrice"> &
    Partial<Pick<import("@prisma/client").ProposalService, "menu" | "gallery" | "serviceName" | "quantity" | "manualAttendance" | "halfQuantity" | "addOns" | "amount" | "courtesyQuantity">>)[];
};

export type ProposalListStatus = "ABERTO" | "FECHADO";

export interface ProposalReferrer {
  name: string;
  sellerId?: string;
  contactId?: string | null;
}

export interface ProposalListRow {
  optionAmountRange?: { min: number; max: number };
  id: string;
  completeClientName: string;
  email: string | null;
  endDate: Date;
  startDate: Date;
  totalAmount: number;
  approved: boolean;
  createdAt: Date;
  referrer?: ProposalReferrer;
}

export interface ProposalReferralRead {
  referrer: ProposalReferrer | null;
  rateBps: number | null;
  rateOrigin?: string;
  rateEstimated?: boolean;
}

export interface ItemListProposalResponse extends ProposalListRow {
  status: ProposalListStatus;
}

export interface ProposalListDailyBucket {
  day: string;
  count: number;
  amount: number;
  approved: number;
}

export interface ProposalWindowDailyAmount {
  day: string;
  amount: number;
  maxAmount: number;
}

export interface ProposalCreationWindow {
  gte: Date;
  lt?: Date;
}

export interface ProposalWindowQuery {
  venueId: string;
  range?: { gte: Date; lt: Date };
  createdAt?: ProposalCreationWindow;
  sellerId?: string;
  partnerContactId?: string;
}

export interface ListProposalDbQuery {
  venueId: string;
  completeClientName?: string;
  email?: string;
  whatsapp?: string;
  approved?: boolean;
  minAmount?: number;
  maxAmount?: number;
  range?: { gte: Date; lt: Date };
  createdAt?: ProposalCreationWindow;
  sortBy: "startDate" | "totalAmount" | "status" | "createdAt";
  sortDir: "asc" | "desc";
  skip?: number;
  take?: number;
  sellerId?: string;
  partnerContactId?: string;
  includeOrigin?: boolean;
}

export interface UpdateProposalServices{
  proposalId: string;
  serviceIds?: string[]
  serviceLines?: ServiceQuoteLine[]
}

export interface TrafficSourceTypes {
  all: number;
  other: number;
  google: number;
  friend: number;
  seller: number;
  chatgpt: number;
  tikTok: number;
  facebook: number;
  instagram: number;
  airbnb: number;
}

export interface TrafegoCountResponse {
  all: number;
  sortedSources: { name: string; count: number }[];
  categories: EventCategoryCount[];
}

export interface MonthProposalDataCount{
  year: number
}
export interface MonthlyRevenueAnalysisParams{
  year: number,
  venueId: string,
  month: number,
  approved: boolean
}

type TrafficSource = "AIRBNB" | "GOOGLE" | "INSTAGRAM" | "TIKTOK" | "OTHER" | "FRIEND" | "FACEBOOK" | "SELLER" | "CHATGPT";

type ProposalType = "EVENT" | "OTHER" | "BARTER" | "PRODUCTION" | "OVERNIGHT"

export interface ProposalPresentationImage {
  id: string;
  imageUrl: string;
  description: string | null;
  position: number;
}

export interface ProposalImageCatalogItem {
  id: string;
  imageUrl: string;
  description: string | null;
  position: number;
  isShowOnProposal: boolean;
}

export interface ProposalPresentationAmenity {
  name: string;
  position: number;
  description: string | null;
  images: string[];
  imageUrl: string | null;
  videoUrl: string | null;
}

export interface ProposalPresentation {
  name: string;
  description: string | null;
  slogan: string | null;
  logoUrl: string | null;
  faviconUrl: string | null;
  city: string;
  state: string;
  neighborhood: string;
  street: string;
  streetNumber: string;
  maxGuest: number;
  hasOvernightStay: boolean;
  checkIn: string | null;
  checkOut: string | null;
  minimumNights: number | null;
  openingHour: string | null;
  closingHour: string | null;
  url: string | null;
  instagramUrl: string | null;
  facebookUrl: string | null;
  tiktokUrl: string | null;
  tourVideoUrl: string | null;
  whatsappNumber: string | null;
  links: ResolvedVenueLink[];
  proposalPrimaryColor: string | null;
  proposalSecondaryColor: string | null;
  proposalTextColor: string | null;
  canReorder: boolean;
  images: ProposalPresentationImage[];
  catalog: ProposalImageCatalogItem[];
  amenities: ProposalPresentationAmenity[];
}

export interface ProposalPresentationRecord extends Omit<ProposalPresentation, "canReorder" | "catalog" | "links"> {
  venueId: string;
  linkRows?: VenueLinkRow[];
  email?: string | null;
  organizationUrl?: string | null;
}

export interface VenueImageForReorder {
  id: string;
  imageUrl: string;
  description: string | null;
  position: number;
}

export interface VenueImagesForReorder {
  venueId: string;
  visible: VenueImageForReorder[];
  hiddenPositions: number[];
}

export interface VenueImagesForChoice {
  venueId: string;
  images: ProposalImageCatalogItem[];
}

export interface ImageChoiceUpdate {
  id: string;
  position: number;
  isShowOnProposal: boolean;
}

export interface ReportProposalWhere {
  venueId: string;
  approved?: true;
  createdAt?: { gte: Date; lt: Date };
  startDate?: { gte: Date; lt: Date };
  eventCategory?: EventCategory | null;
}

export interface LeadTimeReportRow {
  createdAt: Date;
  startDate: Date;
  approved: boolean;
}

export interface ServiceAdherenceReportRow {
  id: string;
  proposalServices: { serviceId: string; amount: number | null; service: { name: string } }[];
}

export interface EventProfileReportRow {
  guestNumber: number;
  eventCategory: EventCategory | null;
}

export interface EventOriginReportRow {
  city: string | null;
  state: string | null;
  neighborhood: string | null;
}

export interface VisitStudyLinkedQuery {
  venueId: string;
  proposalIds: string[];
}

export interface VisitStudyLinkedRow {
  id: string;
  approved: boolean;
  closings: { type: string; createdAt: Date }[];
}

export interface VisitStudyComparisonQuery {
  venueId: string;
  range: { gte: Date; lt: Date };
}

export interface VisitStudyComparisonRow {
  id: string;
  approved: boolean;
  hasVisit: boolean;
}

export interface AdsReportProposalRow {
  createdAt: Date;
  trafficSource: TrafficSource;
  approved: boolean;
  totalAmount: number;
}

export interface SimulatorBaselineProposalRow {
  startDate: Date;
  approved: boolean;
  totalAmount: number;
  basePrice: number;
}

export interface CommercialAnalysisReportRow {
  startDate: Date;
  endDate: Date;
  createdAt: Date;
  approved: boolean;
  totalAmount: number;
  basePrice: number;
  guestNumber: number;
  eventCategory: EventCategory | null;
  trafficSource: TrafficSource;
  discountPercent: number;
  discountAmount: number;
  type: string;
  proposalServices: {
    serviceId: string;
    amount: number | null;
    service: { name: string; rpaRequired: boolean; rpaMinPeople: number | null };
  }[];
}

export type ProposalAttributionInput = Pick<CreateProposalInDbParams,
  "venueId" | "referralCode" | "linkTreeReferralCode" | "submissionKey" | "attributionRequestHash">;

export interface ProposalRepositoryInterface {
  delete: (params: string) => Promise<Proposal | null>
  getById: (params: string) => Promise<ProposalWithRelations | null>
  getPresentation: (proposalId: string) => Promise<ProposalPresentationRecord | null>
  listVenueImagesForReorder: (proposalId: string) => Promise<VenueImagesForReorder | null>
  applyImagePositions: (updates: { id: string; position: number }[]) => Promise<void>
  listVenueImageCatalog: (proposalId: string) => Promise<VenueImagesForChoice | null>
  applyImageChoice: (updates: ImageChoiceUpdate[]) => Promise<void>
  update: (params: UpdateProposalInDbParam) => Promise<Proposal | null> 
  updateServices: (params: UpdateProposalServices) => Promise<Proposal | null> 
  createPerDay: (params: CreateProposalInDbParams) => Promise<Proposal | null>
  findLinkTreeReplay?: (params: ProposalAttributionInput) => Promise<Proposal | null>
  createPerPerson: (params: CreateProposalInDbParams) => Promise<Proposal | null>
  analysisByMonth: (params: GetVenueAnalysisByMonthDbSchema) => Promise<Proposal[] | null>
  revenueYearsProposals: (venueId: string) => Promise<{ years: number[]; proposals: MonthlyAverageProposal[] }>
  monthlyRevenueAnalysis: (params: MonthlyRevenueAnalysisParams) => Promise<number | null>
  updatePersonalInfo: (params: UpdatePersonalInfoProposalSchema) => Promise<Proposal | null> 
  trafficCount: (params: GetTrafficCountVenueDbSchema) => Promise<TrafegoCountResponse | null>
  list: (params: ListProposalDbQuery) => Promise<{ items: ProposalListRow[]; total: number }>
  readReferral: (venueId: string, proposalId: string) => Promise<ProposalReferralRead | null>
  summarize: (params: ListProposalDbQuery) => Promise<ProposalListDailyBucket[]>
  summarizeWindow: (params: ProposalWindowQuery) => Promise<ProposalWindowDailyAmount[]>
  leadTimeRows: (where: ReportProposalWhere) => Promise<LeadTimeReportRow[]>
  serviceAdherenceRows: (where: ReportProposalWhere) => Promise<ServiceAdherenceReportRow[]>
  eventProfileRows: (where: ReportProposalWhere) => Promise<EventProfileReportRow[]>
  eventOriginRows: (where: ReportProposalWhere) => Promise<EventOriginReportRow[]>
  adsReportRows: (where: ReportProposalWhere) => Promise<AdsReportProposalRow[]>
  commercialAnalysisRows: (venueId: string, year: number) => Promise<CommercialAnalysisReportRow[]>
  simulatorBaselineRows: (venueId: string, range: { gte: Date; lt: Date }) => Promise<SimulatorBaselineProposalRow[]>
  visitStudyLinked: (query: VisitStudyLinkedQuery) => Promise<VisitStudyLinkedRow[]>
  visitStudyComparison: (query: VisitStudyComparisonQuery) => Promise<VisitStudyComparisonRow[]>
}
