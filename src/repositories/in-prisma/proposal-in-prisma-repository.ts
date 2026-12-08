import { Prisma, PrismaClient, Proposal } from "@prisma/client"
import { AdsReportProposalRow, EventOriginReportRow, EventProfileReportRow, LeadTimeReportRow, ListProposalDbQuery, ProposalListDailyBucket, ProposalListRow, ProposalWindowQuery, ReportProposalWhere, ServiceAdherenceReportRow, VisitStudyComparisonQuery, VisitStudyComparisonRow, VisitStudyLinkedQuery, VisitStudyLinkedRow } from "../interface/proposal-repository-interface";
import { UpdateProposalInDbParam } from "../../zod/proposal/update-proposal-in-db-params-schema";
import { CreateProposalInDbParams, ImageChoiceUpdate, MonthlyRevenueAnalysisParams, MonthProposalDataCount, ProposalPresentationRecord, ProposalRepositoryInterface, ProposalWithRelations, TrafegoCountResponse, TrafficSourceTypes, UpdateProposalServices, VenueImagesForChoice, VenueImagesForReorder } from "../interface/proposal-repository-interface"
import { GetTrafficCountVenueDbSchema } from "../../zod/venue/get-venue-traffic-count-db-schema";
import { GetVenueAnalysisByMonthDbSchema } from "../../zod/venue/get-venue-analysis-by-month-db-schema";
import { UpdatePersonalInfoProposalSchema } from "../../zod/proposal/update-personal-info-proposal-params-schema";
import { sortImagePositionUpdates } from "../../functions/plan-visible-image-positions";
import { ServiceQuoteLine } from "../../functions/quote-service-lines";
import { MonthlyAverageProposal, yearsProposalWhere } from "../../functions/monthly-average-by-years";
import { revenueEventWhere, revenueYears } from "../../functions/same-month-revenue-by-year";
import { OCCUPANCY_GROUPS } from "../../functions/report-occupancy";
import { reportYearRange } from "../../functions/report-year-range";
import { eventCategoryCounts } from "../../functions/event-category";
import { createWithUniquePublicCode, proposalPublicLookup, resolveProposalId } from "../../functions/proposal-public-key";
import { proposalServiceWrite, syncProposalServiceIds } from "../../functions/proposal-service-sync";
export class PrismaProposalRepository implements ProposalRepositoryInterface {

  constructor(private readonly prisma: PrismaClient) { }

  async createPerPerson(params: CreateProposalInDbParams): Promise<Proposal | null> {

    const { serviceIds, serviceLines, venueId, rentalPricing, ...rest } = params

    return createWithUniquePublicCode((publicCode) => this.prisma.proposal.create({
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

    const { serviceIds, serviceLines, rentalPricing, ...rest } = params

    return createWithUniquePublicCode((publicCode) => this.prisma.proposal.create({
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

  async update(reference: UpdateProposalInDbParam): Promise<Proposal | null> {
    const { serviceIds, serviceLines, ...rest } = reference.data
    const where = { id: reference.proposalId, ...(reference.expectedUpdatedAt ? { updatedAt: reference.expectedUpdatedAt } : {}) };
    const write = proposalServiceWrite(serviceIds, serviceLines !== undefined)
    if (write.kind === "replace") {
      const existing = await this.prisma.proposalService.findMany({
        where: { proposalId: reference.proposalId },
        select: { serviceId: true, menu: true, gallery: true, serviceName: true },
      });
      return await this.prisma.proposal.update({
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
      return await this.prisma.proposal.update({
        where,
        data: rest,
      })
    }

    const currentServiceIds = await this.currentServiceIds(reference.proposalId)
    const { connect, disconnect } = syncProposalServiceIds(currentServiceIds, serviceIds ?? [])
    return await this.prisma.proposal.update({
      where,
      data: {
        ...rest,
        proposalServices: this.serviceIdSync(reference.proposalId, connect, disconnect),
      },
    })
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
    if (write.kind === "preserve") {
      return await this.prisma.proposal.findUnique({ where: { id } })
    }
    if (write.kind === "replace") {
      return await this.prisma.proposal.update({
        where: { id },
        data: {
          proposalServices: {
            deleteMany: {},
            create: serviceLineRows(serviceLines, serviceIds),
          },
        },
      })
    }
    const { connect, disconnect } = syncProposalServiceIds(await this.currentServiceIds(id), serviceIds ?? [])
    return await this.prisma.proposal.update({
      where: { id },
      data: {
        proposalServices: this.serviceIdSync(id, connect, disconnect),
      },
    })
  }

  private async currentServiceIds(proposalId: string): Promise<string[]> {
    const currentServices = await this.prisma.proposal.findUnique({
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

    const proposalAccount = trafegoCounts.reduce(
      (acc, curr) => acc + curr._count.trafficSource,
      0
    );

    const trafficData = {
      all: proposalAccount,
      google:
        trafegoCounts.find((item) => item.trafficSource === "GOOGLE")?._count
          .trafficSource || 0,
      instagram:
        trafegoCounts.find((item) => item.trafficSource === "INSTAGRAM")?._count
          .trafficSource || 0,
      tikTok:
        trafegoCounts.find((item) => item.trafficSource === "TIKTOK")?._count
          .trafficSource || 0,
      facebook:
        trafegoCounts.find((item) => item.trafficSource === "FACEBOOK")?._count
          .trafficSource || 0,
      friend:
        trafegoCounts.find((item) => item.trafficSource === "FRIEND")?._count
          .trafficSource || 0,
      other:
        trafegoCounts.find((item) => item.trafficSource === "OTHER")?._count
          .trafficSource || 0,
      airbnb:
        trafegoCounts.find((item) => item.trafficSource === "AIRBNB")?._count
          .trafficSource || 0,
    };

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
    const { optionSet, ...details } = proposal;
    if (!optionSet) return { ...details, optionSet: null };
    const { draft, ...publication } = optionSet;
    return { ...details, optionSet: { ...publication, draftOptionCount: Array.isArray(draft) ? draft.length : 0 } };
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
    return await this.prisma.proposal.delete({
      where: {
        id: reference
      }
    })
  }

  async updatePersonalInfo({ proposalId, data }: UpdatePersonalInfoProposalSchema): Promise<Proposal | null> {
    const id = await this.proposalIdFromKey(proposalId);
    if (!id) return null;
    const { cep, cpf, city, completeClientName, completeCompanyName, neighborhood, state, street, streetNumber, rg, cnpj, adressComplement, email } = data
    return await this.prisma.proposal.update({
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
    })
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
    };

    const listItem = ({ optionSet, ...row }: Prisma.ProposalGetPayload<{ select: typeof select }>): ProposalListRow => ({
      ...row,
      ...(optionSet?.publishedRevision && !optionSet.selectedOptionId && optionSet.minAmount != null && optionSet.maxAmount != null
        ? { optionAmountRange: { min: optionSet.minAmount, max: optionSet.maxAmount } }
        : {}),
    });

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
    const revenueEvents = await this.prisma.dateEvent.findMany({
      where: revenueEventWhere(venueId),
      select: {
        startDate: true,
        proposal: { select: { totalAmount: true } },
      },
    });
    const years = revenueYears(
      revenueEvents.map((event) => ({
        startDate: event.startDate,
        totalAmount: event.proposal?.totalAmount ?? null,
      }))
    );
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

