import {useIndicatorReports,asCents} from "../../functions/indicator-values";
import { Prisma, PrismaClient, Proposal } from "@prisma/client"
import { reconcilePendingReview } from "../../use-cases/event-reviews/workflow";
import { AdsReportProposalRow, CommercialAnalysisReportRow, EventOriginReportRow, EventProfileReportRow, LeadTimeReportRow, ListProposalDbQuery, ProposalListDailyBucket, ProposalListRow, ProposalReferralRead, ProposalWindowQuery, ReportProposalWhere, ServiceAdherenceReportRow, SimulatorBaselineProposalRow, VisitStudyComparisonQuery, VisitStudyComparisonRow, VisitStudyLinkedQuery, VisitStudyLinkedRow } from "../interface/proposal-repository-interface";
import { UpdateProposalInDbParam } from "../../zod/proposal/update-proposal-in-db-params-schema";
import { CreateProposalInDbParams, ImageChoiceUpdate, MonthlyRevenueAnalysisParams, MonthProposalDataCount, ProposalAttributionInput, ProposalPresentationRecord, ProposalRepositoryInterface, ProposalWithRelations, TrafegoCountResponse, TrafficSourceTypes, UpdateProposalServices, VenueImagesForChoice, VenueImagesForReorder } from "../interface/proposal-repository-interface"
import { GetTrafficCountVenueDbSchema } from "../../zod/venue/get-venue-traffic-count-db-schema";
import { GetVenueAnalysisByMonthDbSchema } from "../../zod/venue/get-venue-analysis-by-month-db-schema";
import { UpdatePersonalInfoProposalSchema } from "../../zod/proposal/update-personal-info-proposal-params-schema";
import { sortImagePositionUpdates } from "../../functions/plan-visible-image-positions";
import { ServiceQuoteLine } from "../../functions/quote-service-lines";
import { resolveSellerIncentiveRate } from "../../use-cases/sellers/seller-incentives";
import { MonthlyAverageProposal, yearsProposalWhere } from "../../functions/monthly-average-by-years";
import { revenueEventWhere, revenueYears } from "../../functions/same-month-revenue-by-year";
import { OCCUPANCY_GROUPS } from "../../functions/report-occupancy";
import { reportYearRange } from "../../functions/report-year-range";
import { eventCategoryCounts } from "../../functions/event-category";
import { createWithUniquePublicCode, proposalPublicLookup, resolveProposalId } from "../../functions/proposal-public-key";
import { proposalServiceWrite, syncProposalServiceIds } from "../../functions/proposal-service-sync";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { HttpUnavailableError } from "../../errors/errors-type/http-unavailable-error";
import { trafficSourceCounts } from "../../functions/traffic-source-counts";
import { attributionWanted, commercialParams, isAttributionReplay, loadReplay, lockReferralOrigin, readOrigin, requireLinkTreeSnapshot, saveSnapshot } from "../../use-cases/partners/attribute";
import { LinkTreeReferralUnavailable } from "../../errors/errors-type/link-tree-referral-unavailable";
import { partnerWritesEnabled } from "../../functions/partner-activation";
import { assertProposalHistoryKept, protectClosedCommission } from "../../use-cases/partners/protect";
import { lockProposalAuditSnapshot, proposalAuditRequested, recordProposalAudit } from "../../use-cases/venue-audit/proposal-audit";

const LIST_SECRET_KEYS = ["rateBps", "secretHash", "partnerLabel", "secret", "publicDigest"] as const;

function partnerProposalWhere(query: { venueId: string; partnerContactId?: string; sellerId?: string }) {
  if (!query.partnerContactId && !query.sellerId) return {};
  return {
    referral: {
      is: {
        venueId: query.venueId,
        partnership: {
          is: { venueId: query.venueId, ...(query.sellerId ? { id: query.sellerId } : {}), ...(query.partnerContactId ? { contactId: query.partnerContactId } : {}) },
        },
      },
    },
  };
}

function pushPartnerSql(filters: Prisma.Sql[], venueId: string, partnerContactId?: string, sellerId?: string) {
  if (!partnerContactId && !sellerId) return;
  filters.push(Prisma.sql`EXISTS (
    SELECT 1 FROM \`referral\` r
    INNER JOIN \`partnership\` s ON s.\`id\` = r.\`partnershipId\`
    WHERE r.\`proposalId\` = \`proposal\`.\`id\`
      AND r.\`venueId\` = ${venueId}
      AND s.\`venueId\` = ${venueId}
      ${partnerContactId ? Prisma.sql`AND s.\`contactId\` = ${partnerContactId}` : Prisma.empty}
      ${sellerId ? Prisma.sql`AND s.\`id\` = ${sellerId}` : Prisma.empty}
  )`);
}

function withoutListSecrets(row: ProposalListRow): ProposalListRow {
  const copy = { ...row } as ProposalListRow & Record<string, unknown>;
  for (const key of LIST_SECRET_KEYS) delete copy[key];
  return copy;
}

export class PrismaProposalRepository implements ProposalRepositoryInterface {

  constructor(private readonly prisma: PrismaClient) { }

  async createPerPerson(params: CreateProposalInDbParams): Promise<Proposal | null> {
    lockReferralOrigin(params);
    const {
      serviceIds, serviceLines, venueId, rentalPricing,
      referralCode: _referralCode, submissionKey: _submissionKey, attributionRequestHash: _requestHash,
      ...rest
    } = commercialParams(params)
    void _referralCode; void _submissionKey; void _requestHash;
    return this.persistProposal(params, (db, publicCode) => db.proposal.create({
      data: {
        ...rest,
        rentalPricing: rentalPricing && { ...rentalPricing, subtotalCents: Math.round(params.basePrice * 100) },
        publicCode,
        venue: {
          connect: {
            id: venueId
          }
        },
        proposalServices: {
          createMany: {
            data: serviceLineRows(serviceLines, serviceIds),
          },
        },
      },
    }));
  }

  async createPerDay(params: CreateProposalInDbParams): Promise<Proposal | null> {
    lockReferralOrigin(params);
    const {
      serviceIds, serviceLines, rentalPricing,
      referralCode: _referralCode, submissionKey: _submissionKey, attributionRequestHash: _requestHash,
      ...rest
    } = commercialParams(params)
    void _referralCode; void _submissionKey; void _requestHash;
    return this.persistProposal(params, (db, publicCode) => db.proposal.create({
      data: {
        ...rest,
        rentalPricing: rentalPricing && { ...rentalPricing, subtotalCents: Math.round(params.basePrice * 100) },
        publicCode,
        proposalServices: {
          createMany: {
            data: serviceLineRows(serviceLines, serviceIds),
          },
        },
      },
    }));
  }

  async findLinkTreeReplay(params: ProposalAttributionInput): Promise<Proposal | null> {
    if (!params.linkTreeReferralCode) return null;
    const origin = readOrigin(params);
    if (!origin) return null;
    try {
      const replay = await loadReplay(this.prisma, params.venueId, origin);
      return replay.kind === "hit" ? replay.proposal : null;
    } catch (error) {
      if (error instanceof HttpConflictError) throw error;
      throw new HttpUnavailableError("Não foi possível verificar o envio. Tente novamente.");
    }
  }

  private async persistProposal(
    params: CreateProposalInDbParams,
    write: (db: PrismaClient | Prisma.TransactionClient, publicCode: string) => Promise<Proposal>,
  ): Promise<Proposal | null> {
    const origin = readOrigin(params);
    const audit = proposalAuditRequested();
    if (!origin || !(await attributionWanted(this.prisma, params.venueId, origin))) {
      if (audit) return createWithUniquePublicCode((publicCode) => this.prisma.$transaction(async (tx) => {
        const proposal = await write(tx, publicCode);
        await recordProposalAudit(tx, "PROPOSAL_CREATED", proposal, null);
        return proposal;
      }));
      return createWithUniquePublicCode((publicCode) => write(this.prisma, publicCode));
    }
    try {
      if (!origin.linkTreeReferralCode) {
        const early = await loadReplay(this.prisma, params.venueId, origin);
        if (early.kind === "hit") return early.proposal;
      }
      const saved = await createWithUniquePublicCode((publicCode) => this.prisma.$transaction(async (tx) => {
        const again = await loadReplay(tx, params.venueId, origin);
        if (again.kind === "hit") return again.proposal;
        const snapshot = origin.linkTreeReferralCode
          ? await requireLinkTreeSnapshot(tx, params.venueId, origin.linkTreeReferralCode)
          : undefined;
        if (snapshot) {
          const concurrent = await loadReplay(tx, params.venueId, origin);
          if (concurrent.kind === "hit") return concurrent.proposal;
        }
        const proposal = await write(tx, publicCode);
        await saveSnapshot(tx, params.venueId, proposal.id, origin, new Date(), snapshot);
        if (audit) await recordProposalAudit(tx, "PROPOSAL_CREATED", proposal, null);
        return proposal;
      }, origin.linkTreeReferralCode ? { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } : undefined));
      if (origin.linkTreeReferralCode && !isAttributionReplay(saved)) {
        console.info(JSON.stringify({ event: "seller_link_tree_submission", result: "created", venueId: params.venueId }));
      }
      return saved;
    } catch (error) {
      if (
        error instanceof HttpConflictError ||
        error instanceof HttpUnavailableError ||
        error instanceof HttpBadRequestError
      ) throw error;
      const recovered = await loadReplay(this.prisma, params.venueId, origin).catch((replayError: unknown) => {
        if (replayError instanceof HttpConflictError) throw replayError;
        return null;
      });
      if (recovered?.kind === "hit") return recovered.proposal;
      if (origin.linkTreeReferralCode) {
        const result = error instanceof LinkTreeReferralUnavailable ? "unavailable" : "failed";
        console.info(JSON.stringify({ event: "seller_link_tree_submission", result, venueId: params.venueId }));
      }
      if (error instanceof LinkTreeReferralUnavailable) throw error;
      throw new HttpUnavailableError("Nao foi possivel gravar o orcamento. Envie de novo.");
    }
  }

  async update(reference: UpdateProposalInDbParam): Promise<Proposal | null> {
    const { serviceIds, serviceLines, ...rest } = reference.data
    const where = { id: reference.proposalId, ...(reference.expectedUpdatedAt ? { updatedAt: reference.expectedUpdatedAt } : {}) };
    const write = proposalServiceWrite(serviceIds, serviceLines !== undefined)
    const run = async (db: Prisma.TransactionClient | PrismaClient) => {
      if (write.kind === "replace") {
        const existing = await db.proposalService.findMany({
          where: { proposalId: reference.proposalId },
          select: { serviceId: true, menu: true, gallery: true, serviceName: true },
        });
        return db.proposal.update({
          where,
          data: {
            ...rest,
            proposalServices: {
              deleteMany: {},
              create: serviceLineRows(serviceLines, serviceIds, existing),
            },
          },
        })
      }
      if (write.kind === "preserve") {
        return db.proposal.update({ where, data: rest })
      }
      const currentServiceIds = await this.currentServiceIds(reference.proposalId, db)
      const { connect, disconnect } = syncProposalServiceIds(currentServiceIds, serviceIds ?? [])
      return db.proposal.update({
        where,
        data: {
          ...rest,
          proposalServices: this.serviceIdSync(reference.proposalId, connect, disconnect),
        },
      })
    }
    try {
      return await this.withCommissionGuard(reference.proposalId, {
        ...rest,
        servicesChanged: serviceIds !== undefined || serviceLines !== undefined,
      }, run, "whatsapp" in rest || "completeClientName" in rest)
    } catch (error) {
      if (reference.expectedUpdatedAt && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new HttpConflictError("O orçamento foi alterado. Recarregue antes de salvar.", true);
      }
      throw error;
    }
  }

  private withCommissionGuard(
    proposalId: string,
    patch: Parameters<typeof protectClosedCommission>[2],
    write: (db: Prisma.TransactionClient | PrismaClient) => Promise<Proposal | null>,
    reviewRecipientChanged = false,
  ): Promise<Proposal | null> {
    const protect = partnerWritesEnabled();
    const audit = proposalAuditRequested();
    if (!protect && !audit && !reviewRecipientChanged) return write(this.prisma);
    return this.prisma.$transaction(async (tx) => {
      if (protect) await protectClosedCommission(tx, proposalId, patch);
      const before = audit ? await lockProposalAuditSnapshot(tx, proposalId) : null;
      const saved = await write(tx);
      if (saved && reviewRecipientChanged) await reconcilePendingReview(tx, proposalId, "RECIPIENT_CHANGED");
      if (before) await recordProposalAudit(tx, "PROPOSAL_UPDATED", saved, before);
      return saved;
    });
  }

  private proposalIdFromKey(key: string): Promise<string | null> {
    return resolveProposalId(key, async (code) => {
      const proposal = await this.prisma.proposal.findUnique({
        where: { publicCode: code },
        select: { id: true },
      });
      return proposal?.id ?? null;
    });
  }

  async updateServices({ serviceIds, serviceLines, proposalId }: UpdateProposalServices): Promise<Proposal | null> {
    const id = await this.proposalIdFromKey(proposalId);
    if (!id) return null;
    const write = proposalServiceWrite(serviceIds, serviceLines !== undefined)
    const run = async (db: Prisma.TransactionClient | PrismaClient) => {
      if (write.kind === "preserve") {
        return db.proposal.findUnique({ where: { id } })
      }
      if (write.kind === "replace") {
        return db.proposal.update({
          where: { id },
          data: {
            proposalServices: {
              deleteMany: {},
              create: serviceLineRows(serviceLines, serviceIds),
            },
          },
        })
      }
      const { connect, disconnect } = syncProposalServiceIds(await this.currentServiceIds(id, db), serviceIds ?? [])
      return db.proposal.update({
        where: { id },
        data: {
          proposalServices: this.serviceIdSync(id, connect, disconnect),
        },
      })
    }
    if (write.kind === "preserve") return run(this.prisma);
    return this.withCommissionGuard(id, { servicesChanged: true }, run)
  }

  private async currentServiceIds(proposalId: string, db: Prisma.TransactionClient | PrismaClient = this.prisma): Promise<string[]> {
    const currentServices = await db.proposal.findUnique({
      where: { id: proposalId },
      include: {
        proposalServices: {
          select: { serviceId: true },
        },
      },
    });
    return currentServices?.proposalServices.map((relation) => relation.serviceId) || [];
  }

  private serviceIdSync(proposalId: string, connect: string[], disconnect: string[]) {
    return {
      create: connect.map((serviceId) => ({
        service: { connect: { id: serviceId } },
      })),
      deleteMany: disconnect.map((serviceId) => ({
        serviceId,
        proposalId,
      })),
    }
  }

  async trafficCount({ year, venueId, approved }: GetTrafficCountVenueDbSchema): Promise<TrafegoCountResponse | null> {
    const where = {
      venueId,
      ...(approved && {
        approved: true,
      }),
      startDate: reportYearRange(year),
    };
    const [trafegoCounts, categoryCounts] = await Promise.all([
      this.prisma.proposal.groupBy({
        by: ["trafficSource"],
        _count: {
          trafficSource: true,
        },
        where,
      }),
      this.prisma.proposal.groupBy({
        by: ["eventCategory"],
        _count: {
          _all: true,
        },
        _sum: {
          totalAmount: true,
        },
        where,
      }),
    ]);

    const trafficData = trafficSourceCounts(trafegoCounts.map((item) => ({
      trafficSource: item.trafficSource,
      count: item._count.trafficSource,
    })));

    // Criar lista apenas com as fontes de tráfego (excluindo "all")
    const trafegoList = Object.keys(trafficData)
      .filter(key => key !== "all") // Excluir o campo "all"
      .map((key) => ({
        name: key,
        count: trafficData[key as keyof TrafficSourceTypes],
      }));

    // Ordenando baseado no valor de cada fonte
    const sortedSources = trafegoList.sort(
      (a, b) => b.count - a.count
    );

    const categories = eventCategoryCounts(
      categoryCounts.map((item) => ({
        eventCategory: item.eventCategory,
        count: item._count._all,
        amount: item._sum.totalAmount ?? 0,
      }))
    );

    return { all: trafficData.all, sortedSources, categories };
  }


  async getById(reference: string): Promise<ProposalWithRelations | null> {
    const lookup = proposalPublicLookup(reference);
    if (!lookup) return null;
    const proposal = await this.prisma.proposal.findUnique({
      where: lookup.kind === "id" ? { id: lookup.id } : { publicCode: lookup.code },
      include: {
        optionSet: { select: { publishedRevision: true, selectedOptionId: true, draft: true } },
        proposalServices: {
          include: {
            service: true
          }
        },
        histories: {
          orderBy: {
            createdAt: "asc"
          }
        },
        payments: {
          orderBy: {
            createdAt: "asc"
          }
        },
        personList: {
          orderBy: {
            name: "asc"
          }
        },
      }
    });
    if (!proposal) return null;
    const { optionSet, proposalServices, ...details } = proposal;
    const publicLines = proposalServices.map(({ service, ...line }) => {
      const { warnWhenTeamMissing: _internal, ...publicService } = service;
      return { ...line, service: publicService };
    });
    if (!optionSet) return { ...details, proposalServices: publicLines, optionSet: null };
    const { draft, ...publication } = optionSet;
    return { ...details, proposalServices: publicLines, optionSet: { ...publication, draftOptionCount: Array.isArray(draft) ? draft.length : 0 } };
  }

  async getPresentation(proposalId: string): Promise<ProposalPresentationRecord | null> {
    const lookup = proposalPublicLookup(proposalId);
    if (!lookup) return null;
    const proposal = await this.prisma.proposal.findUnique({
      where: lookup.kind === "id" ? { id: lookup.id } : { publicCode: lookup.code },
      select: {
        venue: {
          select: {
            id: true,
            name: true,
            description: true,
            slogan: true,
            logoUrl: true,
            faviconUrl: true,
            city: true,
            state: true,
            neighborhood: true,
            street: true,
            streetNumber: true,
            maxGuest: true,
            hasOvernightStay: true,
            checkIn: true,
            checkOut: true,
            minimumNights: true,
            openingHour: true,
            closingHour: true,
            url: true,
            instagramUrl: true,
            facebookUrl: true,
            tiktokUrl: true,
            tourVideoUrl: true,
            whatsappNumber: true,
            email: true,
            proposalPrimaryColor: true,
            proposalSecondaryColor: true,
            proposalTextColor: true,
            images: {
              where: { isShowOnProposal: true },
              select: {
                id: true,
                imageUrl: true,
                description: true,
                position: true,
              },
              orderBy: [{ position: "asc" }, { id: "asc" }],
            },
            amenities: {
              select: {
                name: true,
                position: true,
                description: true,
                videoUrl: true,
                images: {
                  select: { imageUrl: true },
                  orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                },
              },
              orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            },
            organization: { select: { url: true } },
            links: {
              select: { kind: true, url: true, visible: true, position: true },
              orderBy: { position: "asc" },
            },
          },
        },
      },
    });

    if (!proposal?.venue) {
      return null;
    }

    const venue = proposal.venue;
    return {
      venueId: venue.id,
      name: venue.name,
      description: venue.description,
      slogan: venue.slogan,
      logoUrl: venue.logoUrl,
      faviconUrl: venue.faviconUrl ?? null,
      city: venue.city,
      state: venue.state,
      neighborhood: venue.neighborhood,
      street: venue.street,
      streetNumber: venue.streetNumber,
      maxGuest: venue.maxGuest,
      hasOvernightStay: venue.hasOvernightStay,
      checkIn: venue.checkIn,
      checkOut: venue.checkOut,
      minimumNights: venue.minimumNights,
      openingHour: venue.openingHour,
      closingHour: venue.closingHour,
      url: venue.url,
      instagramUrl: venue.instagramUrl,
      facebookUrl: venue.facebookUrl,
      tiktokUrl: venue.tiktokUrl,
      tourVideoUrl: venue.tourVideoUrl,
      whatsappNumber: venue.whatsappNumber,
      email: venue.email,
      organizationUrl: venue.organization?.url ?? null,
      linkRows: venue.links,
      proposalPrimaryColor: venue.proposalPrimaryColor,
      proposalSecondaryColor: venue.proposalSecondaryColor,
      proposalTextColor: venue.proposalTextColor,
      images: venue.images.map((image) => ({
        id: image.id,
        imageUrl: image.imageUrl,
        description: image.description,
        position: image.position,
      })),
      amenities: venue.amenities.map((amenity) => {
        const images = amenity.images.map((image) => image.imageUrl);
        return {
          name: amenity.name,
          position: amenity.position,
          description: amenity.description,
          images,
          imageUrl: images[0] ?? null,
          videoUrl: amenity.videoUrl,
        };
      }),
    };
  }

  async listVenueImagesForReorder(proposalKey: string): Promise<VenueImagesForReorder | null> {
    const proposalId = await this.proposalIdFromKey(proposalKey);
    if (!proposalId) return null;
    const proposal = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: {
        venue: {
          select: {
            id: true,
            images: {
              select: {
                id: true,
                imageUrl: true,
                description: true,
                position: true,
                isShowOnProposal: true,
              },
            },
          },
        },
      },
    });

    if (!proposal?.venue) {
      return null;
    }

    const visible = proposal.venue.images
      .filter((image) => image.isShowOnProposal === true)
      .map((image) => ({
        id: image.id,
        imageUrl: image.imageUrl,
        description: image.description,
        position: image.position,
      }))
      .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    const hiddenPositions = proposal.venue.images
      .filter((image) => image.isShowOnProposal !== true)
      .map((image) => image.position);

    return {
      venueId: proposal.venue.id,
      visible,
      hiddenPositions,
    };
  }

  async applyImagePositions(updates: { id: string; position: number }[]): Promise<void> {
    const ordered = sortImagePositionUpdates(updates);
    await this.prisma.$transaction(
      ordered.map((item: { id: string; position: number }) =>
        this.prisma.image.update({
          where: { id: item.id },
          data: { position: item.position },
        })
      )
    );
  }

  async listVenueImageCatalog(proposalKey: string): Promise<VenueImagesForChoice | null> {
    const proposalId = await this.proposalIdFromKey(proposalKey);
    if (!proposalId) return null;
    const proposal = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: {
        venue: {
          select: {
            id: true,
            images: {
              select: {
                id: true,
                imageUrl: true,
                description: true,
                position: true,
                isShowOnProposal: true,
              },
            },
          },
        },
      },
    });

    if (!proposal?.venue) {
      return null;
    }

    return {
      venueId: proposal.venue.id,
      images: proposal.venue.images
        .map((image) => ({
          id: image.id,
          imageUrl: image.imageUrl,
          description: image.description,
          position: image.position,
          isShowOnProposal: image.isShowOnProposal === true,
        }))
        .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)),
    };
  }

  async applyImageChoice(updates: ImageChoiceUpdate[]): Promise<void> {
    const ordered = [...updates].sort((left, right) => left.id.localeCompare(right.id));
    await this.prisma.$transaction(
      ordered.map((item) =>
        this.prisma.image.update({
          where: { id: item.id },
          data: {
            position: item.position,
            isShowOnProposal: item.isShowOnProposal,
          },
        })
      )
    );
  }

  async delete(reference: string): Promise<Proposal | null> {
    const protect = partnerWritesEnabled();
    const audit = proposalAuditRequested();
    if (!protect && !audit) {
      return this.prisma.proposal.delete({ where: { id: reference } });
    }
    return this.prisma.$transaction(async (tx) => {
      if (protect) await assertProposalHistoryKept(tx, reference);
      const before = audit ? await lockProposalAuditSnapshot(tx, reference) : null;
      const deleted = await tx.proposal.delete({ where: { id: reference } });
      if (before) await recordProposalAudit(tx, "PROPOSAL_DELETED", deleted, before);
      return deleted;
    });
  }

  async updatePersonalInfo({ proposalId, data }: UpdatePersonalInfoProposalSchema): Promise<Proposal | null> {
    const id = await this.proposalIdFromKey(proposalId);
    if (!id) return null;
    const { cep, cpf, city, completeClientName, completeCompanyName, neighborhood, state, street, streetNumber, rg, cnpj, adressComplement, email } = data
    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.proposal.update({
      where: {
        id
      },
      data: {
        cpf,
        cep,
        city,
        state,
        cnpj,
        street,
        completeClientName,
        completeCompanyName,
        email,
        streetNumber,
        neighborhood,
        adressComplement,
        rg: rg ?? null,
      } as Prisma.ProposalUpdateInput,
      });
      await reconcilePendingReview(tx, id, "RECIPIENT_CHANGED");
      return saved;
    });
  }

  async list(query: ListProposalDbQuery): Promise<{ items: ProposalListRow[]; total: number }> {
    const where = {
      venueId: query.venueId,
      ...(query.email && {
        email: { contains: query.email },
      }),
      ...(query.completeClientName && {
        completeClientName: { contains: query.completeClientName },
      }),
      ...(query.whatsapp && {
        OR: whatsappTerms(query.whatsapp).map((term) => ({ whatsapp: { contains: term } })),
      }),
      ...(query.approved !== undefined && { approved: query.approved }),
      ...((query.minAmount !== undefined || query.maxAmount !== undefined) && {
        AND: [{
          OR: [
            {
              optionSet: {
                is: {
                  publishedRevision: { gt: 0 },
                  selectedOptionId: null,
                  ...(query.minAmount !== undefined && { maxAmount: { gte: query.minAmount } }),
                  ...(query.maxAmount !== undefined && { minAmount: { lte: query.maxAmount } }),
                },
              },
            },
            {
              optionSet: { isNot: { publishedRevision: { gt: 0 }, selectedOptionId: null } },
              totalAmount: {
                ...(query.minAmount !== undefined && { gte: query.minAmount }),
                ...(query.maxAmount !== undefined && { lte: query.maxAmount }),
              },
            },
          ],
        }],
      }),
      ...(query.range && {
        startDate: { gte: query.range.gte, lt: query.range.lt },
      }),
      ...(query.createdAt && {
        createdAt: {
          gte: query.createdAt.gte,
          ...(query.createdAt.lt ? { lt: query.createdAt.lt } : {}),
        },
      }),
      ...partnerProposalWhere(query),
    };
    const orderField = query.sortBy === "status" ? "approved" : query.sortBy;
    const orderBy = [{ [orderField]: query.sortDir }, { id: "asc" as const }];
    const select = {
      id: true,
      completeClientName: true,
      email: true,
      endDate: true,
      startDate: true,
      totalAmount: true,
      approved: true,
      createdAt: true,
      optionSet: { select: { publishedRevision: true, selectedOptionId: true, minAmount: true, maxAmount: true } },
      ...(query.includeOrigin
        ? { referral: { select: { partnerLabel: true, partnership: { select: { id: true, contactId: true } } } } }
        : {}),
    };

    const listItem = (item: Prisma.ProposalGetPayload<{ select: typeof select }>): ProposalListRow => {
      const { optionSet, referral, ...row } = item;
      const origin = referral as { partnerLabel: string; partnership?: { id?: string; contactId: string | null } | null } | null | undefined;
      return withoutListSecrets({
        ...row,
        ...(optionSet?.publishedRevision && !optionSet.selectedOptionId && optionSet.minAmount != null && optionSet.maxAmount != null
          ? { optionAmountRange: { min: optionSet.minAmount, max: optionSet.maxAmount } }
          : {}),
        ...(query.includeOrigin && origin?.partnership && (origin.partnership.id || origin.partnership.contactId)
          ? { referrer: { name: origin.partnerLabel, ...(origin.partnership.id ? { sellerId: origin.partnership.id } : {}), contactId: origin.partnership.contactId } }
          : {}),
      });
    };

    if (query.take === undefined) {
      const items = await this.prisma.proposal.findMany({ where, select, orderBy });
      return { items: items.map(listItem), total: items.length };
    }

    const [total, items] = await Promise.all([
      this.prisma.proposal.count({ where }),
      this.prisma.proposal.findMany({
        where,
        select,
        orderBy,
        skip: query.skip ?? 0,
        take: query.take,
      }),
    ]);

    return { items: items.map(listItem), total };
  }

  async summarize(query: ListProposalDbQuery): Promise<ProposalListDailyBucket[]> {
    // startDate e DATETIME. DATE_FORMAT le o calendario gravado, que e o wall-clock.
    const filters: Prisma.Sql[] = [Prisma.sql`venueId = ${query.venueId}`];
    if (query.range) {
      filters.push(Prisma.sql`startDate >= ${query.range.gte}`);
      filters.push(Prisma.sql`startDate < ${query.range.lt}`);
    }
    if (query.approved !== undefined) {
      filters.push(Prisma.sql`approved = ${query.approved}`);
    }
    if (query.minAmount !== undefined) {
      filters.push(Prisma.sql`totalAmount >= ${query.minAmount}`);
    }
    if (query.maxAmount !== undefined) {
      filters.push(Prisma.sql`totalAmount <= ${query.maxAmount}`);
    }
    if (query.completeClientName) {
      filters.push(Prisma.sql`completeClientName LIKE ${containsLike(query.completeClientName)}`);
    }
    if (query.email) {
      filters.push(Prisma.sql`email LIKE ${containsLike(query.email)}`);
    }
    if (query.whatsapp) {
      const likes = whatsappTerms(query.whatsapp).map((term) => Prisma.sql`whatsapp LIKE ${containsLike(term)}`);
      filters.push(Prisma.sql`(${Prisma.join(likes, " OR ")})`);
    }
    if (query.createdAt) {
      filters.push(Prisma.sql`createdAt >= ${query.createdAt.gte}`);
      if (query.createdAt.lt) filters.push(Prisma.sql`createdAt < ${query.createdAt.lt}`);
    }
    pushPartnerSql(filters, query.venueId, query.partnerContactId, query.sellerId);

    const rows = await this.prisma.$queryRaw<Array<{ day: string; count: bigint; amount: number | null; approved: bigint | number | null }>>(Prisma.sql`
      SELECT DATE_FORMAT(\`startDate\`, '%Y-%m-%d') AS day,
             COUNT(*) AS count,
             COALESCE(SUM(\`totalAmount\`), 0) AS amount,
             COALESCE(SUM(\`approved\`), 0) AS approved
      FROM \`proposal\`
      WHERE ${Prisma.join(filters, " AND ")}
      GROUP BY DATE_FORMAT(\`startDate\`, '%Y-%m-%d')
    `);

    return rows.map((row) => ({
      day: String(row.day).slice(0, 10),
      count: Number(row.count),
      amount: Number(row.amount ?? 0),
      approved: Number(row.approved ?? 0),
    }));
  }

  async summarizeWindow(query: ProposalWindowQuery) {
    const filters: Prisma.Sql[] = [Prisma.sql`venueId = ${query.venueId}`];
    if (query.range) {
      filters.push(Prisma.sql`startDate >= ${query.range.gte}`);
      filters.push(Prisma.sql`startDate < ${query.range.lt}`);
    }
    if (query.createdAt) {
      filters.push(Prisma.sql`createdAt >= ${query.createdAt.gte}`);
      if (query.createdAt.lt) filters.push(Prisma.sql`createdAt < ${query.createdAt.lt}`);
    }
    pushPartnerSql(filters, query.venueId, query.partnerContactId, query.sellerId);

    const rows = await this.prisma.$queryRaw<Array<{ day: string; amount: number | null; maxAmount: number | null }>>(Prisma.sql`
      SELECT DATE_FORMAT(\`startDate\`, '%Y-%m-%d') AS day,
             COALESCE(SUM(CASE WHEN \`approved\` = 1 THEN \`totalAmount\` ELSE 0 END), 0) AS amount,
             COALESCE(MAX(\`totalAmount\`), 0) AS maxAmount
      FROM \`proposal\`
      WHERE ${Prisma.join(filters, " AND ")}
      GROUP BY DATE_FORMAT(\`startDate\`, '%Y-%m-%d')
    `);

    return rows.map((row) => ({
      day: String(row.day).slice(0, 10),
      amount: Number(row.amount ?? 0),
      maxAmount: Number(row.maxAmount ?? 0),
    }));
  }

  async analysisByMonth({ year, venueId, approved }: GetVenueAnalysisByMonthDbSchema): Promise<any> {
    return await this.prisma.proposal.findMany({
      where: {
        venueId,
        ...(approved && {
          approved: true,
        }),
        startDate: reportYearRange(year),
      },
      select: {
        totalAmount: true,
        startDate: true,
        trafficSource: true,
        guestNumber: true,
        approved: true,
      },
      orderBy: {
        startDate: "asc",
      },
    });
  }

  async revenueYearsProposals(venueId: string): Promise<{ years: number[]; proposals: MonthlyAverageProposal[] }> {
    const years = useIndicatorReports()
      ? revenueYears((await this.prisma.proposal.findMany({
          where: { venueId, approved: true },
          select: { startDate: true, totalAmount: true },
        })).map(row => ({ ...row, totalAmount: asCents(row.totalAmount) / 100 })))
      : revenueYears((await this.prisma.dateEvent.findMany({
          where: revenueEventWhere(venueId),
          select: { startDate: true, proposal: { select: { totalAmount: true } } },
        })).map(event => ({
          startDate: event.startDate, totalAmount: event.proposal?.totalAmount ?? null,
        })));
    if (years.length === 0) return { years, proposals: [] };

    const proposals = await this.prisma.proposal.findMany({
      where: yearsProposalWhere(venueId, years),
      select: { startDate: true, approved: true },
    });
    return { years, proposals };
  }

  async monthlyRevenueAnalysis({ year, month, venueId, approved }: MonthlyRevenueAnalysisParams): Promise<number> {
    const startOfMonth = new Date(year, month - 1, 1);
    const startOfNextMonth = new Date(year, month, 1);

    const proposals = await this.prisma.proposal.findMany({
      where: {
        venueId,
        ...(approved && { approved: true }),
        startDate: {
          gte: startOfMonth,
          lt: startOfNextMonth,
        },
      },
      select: {
        totalAmount: true,
      },
    });
  
    const totalAmount = proposals.reduce((acc, proposal) => acc + proposal.totalAmount, 0);

    return totalAmount

  }

  async leadTimeRows(where: ReportProposalWhere): Promise<LeadTimeReportRow[]> {
    return await this.prisma.proposal.findMany({
      where,
      select: { createdAt: true, startDate: true, approved: true },
    });
  }

  async serviceAdherenceRows(where: ReportProposalWhere): Promise<ServiceAdherenceReportRow[]> {
    return await this.prisma.proposal.findMany({
      where,
      select: {
        id: true,
        proposalServices: {
          select: { serviceId: true, amount: true, service: { select: { name: true } } },
        },
      },
    });
  }

  async eventProfileRows(where: ReportProposalWhere): Promise<EventProfileReportRow[]> {
    return await this.prisma.proposal.findMany({
      where,
      select: { guestNumber: true, eventCategory: true },
    });
  }

  async eventOriginRows(where: ReportProposalWhere): Promise<EventOriginReportRow[]> {
    return await this.prisma.proposal.findMany({
      where,
      select: { city: true, state: true, neighborhood: true },
    });
  }

  async adsReportRows(where: ReportProposalWhere): Promise<AdsReportProposalRow[]> {
    return await this.prisma.proposal.findMany({
      where,
      select: { createdAt: true, trafficSource: true, approved: true, totalAmount: true },
    });
  }

  async simulatorBaselineRows(venueId: string, range: { gte: Date; lt: Date }): Promise<SimulatorBaselineProposalRow[]> {
    return await this.prisma.proposal.findMany({
      where: { venueId, startDate: { gte: range.gte, lt: range.lt } },
      select: { startDate: true, approved: true, totalAmount: true, basePrice: true },
    });
  }

  async commercialAnalysisRows(venueId: string, year: number): Promise<CommercialAnalysisReportRow[]> {
    const previous = reportYearRange(year - 1);
    const current = reportYearRange(year);
    const dayMs = 24 * 60 * 60 * 1000;
    return await this.prisma.proposal.findMany({
      where: {
        venueId,
        OR: [
          { startDate: { gte: previous.gte, lt: current.lt } },
          { createdAt: { gte: new Date(previous.gte.getTime() - dayMs), lt: new Date(current.lt.getTime() + dayMs) } },
        ],
      },
      select: {
        startDate: true,
        endDate: true,
        createdAt: true,
        approved: true,
        totalAmount: true,
        basePrice: true,
        guestNumber: true,
        eventCategory: true,
        trafficSource: true,
        discountPercent: true,
        discountAmount: true,
        type: true,
        proposalServices: {
          select: {
            serviceId: true,
            amount: true,
            service: { select: { name: true, rpaRequired: true, rpaMinPeople: true } },
          },
        },
      },
    });
  }

  async visitStudyLinked({ venueId, proposalIds }: VisitStudyLinkedQuery): Promise<VisitStudyLinkedRow[]> {
    if (proposalIds.length === 0) return [];
    const rows = await this.prisma.proposal.findMany({
      where: { venueId, id: { in: proposalIds } },
      select: {
        id: true,
        approved: true,
        dateEvents: {
          where: { type: { in: [...OCCUPANCY_GROUPS.events] } },
          select: { type: true, createdAt: true },
        },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      approved: row.approved,
      closings: row.dateEvents.map((event) => ({ type: event.type, createdAt: event.createdAt })),
    }));
  }

  async visitStudyComparison({ venueId, range }: VisitStudyComparisonQuery): Promise<VisitStudyComparisonRow[]> {
    const rows = await this.prisma.proposal.findMany({
      where: { venueId, startDate: { gte: range.gte, lt: range.lt } },
      select: {
        id: true,
        approved: true,
        dateEvents: { where: { type: "VISIT" }, select: { id: true }, take: 1 },
      },
    });
    return rows.map((row) => ({ id: row.id, approved: row.approved, hasVisit: row.dateEvents.length > 0 }));
  }

  async readReferral(venueId: string, proposalId: string): Promise<ProposalReferralRead | null> {
    const proposal = await this.prisma.proposal.findFirst({
      where: { id: proposalId, venueId },
      select: {
        id: true,
        startDate: true,
        endDate: true,
        rentalCategoryId: true,
        referral: {
          select: {
            partnerLabel: true,
            rateBps: true,
            sellerIncentives: true,
            commissions: {
              orderBy: { cycle: "desc" }, take: 1,
              select: { rateBps: true, rateOrigin: true },
            },
            partnership: { select: { id: true, contactId: true, venueId: true } },
          },
        },
      },
    });
    if (!proposal) return null;
    const referral = proposal.referral;
    if (!referral || referral.partnership.venueId !== venueId) return { referrer: null, rateBps: null };
    const referrer = { name: referral.partnerLabel, sellerId: referral.partnership.id, contactId: referral.partnership.contactId };
    const commission = referral.commissions[0];
    if (commission) return { referrer, rateBps: commission.rateBps, rateOrigin: commission.rateOrigin ?? undefined, rateEstimated: false };
    if (!referral.sellerIncentives) return { referrer, rateBps: referral.rateBps };
    const estimate = await resolveSellerIncentiveRate(this.prisma, { venueId, partnershipId: referral.partnership.id },
      referral.rateBps, proposal.rentalCategoryId, proposal, new Date());
    return { referrer, rateBps: estimate.rateBps, rateOrigin: estimate.rateOrigin, rateEstimated: true };
  }
}

function containsLike(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

// O whatsapp da proposta e gravado ora com mascara "(11) 99999-8888", ora so com digitos.
function whatsappTerms(value: string): string[] {
  const digits = value.replace(/\D/g, "");
  return digits && digits !== value ? [value, digits] : [value];
}

type StoredServiceLine = Omit<ServiceQuoteLine, "courtesyQuantity"> & { courtesyQuantity?: number };

function serviceLineRows(serviceLines: StoredServiceLine[] | undefined, serviceIds: string[] | undefined, existing: Array<{
  serviceId: string; menu: Prisma.JsonValue; gallery: Prisma.JsonValue; serviceName: string | null;
}> = []) {
  if (serviceLines) {
    const byId = new Map(existing.map((line) => [line.serviceId, line]));
    return serviceLines.map((line) => {
      const menu = line.menu ?? byId.get(line.serviceId)?.menu;
      const gallery = line.gallery ?? byId.get(line.serviceId)?.gallery;
      return {
      serviceId: line.serviceId,
      serviceName: line.serviceName ?? byId.get(line.serviceId)?.serviceName ?? undefined,
      pricingType: line.pricingType,
      unitPrice: line.unitPrice,
      ...(line.negotiatedPrice ? { negotiatedPrice: true } : {}),
      quantity: line.quantity,
      courtesyQuantity: line.courtesyQuantity ?? 0,
      halfQuantity: line.halfQuantity,
      manualAttendance: line.manualAttendance,
      ...(line.addOns ? { addOns: line.addOns } : {}),
      ...(Array.isArray(menu) ? { menu: menu as Prisma.InputJsonArray } : {}),
      ...(Array.isArray(gallery) ? { gallery: gallery as Prisma.InputJsonArray } : {}),
      amount: line.amount,
      };
    })
  }
  return serviceIds?.map((serviceId) => ({ serviceId })) || []
}

