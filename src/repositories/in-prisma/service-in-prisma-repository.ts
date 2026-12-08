import { PrismaClient, Service } from "@prisma/client"
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { ServiceRepositoryInterface } from "../interface/service-repository-interface"
import { ServiceForQuote } from "../../functions/quote-service-lines"
import { CreateServiceRequestParams } from "../../zod/services/create-service-params-schema"
import { ListServiceRequestQuerySchema } from "../../zod/services/list-service-query-schema"
import { UpdateServiceRequestParams } from "../../zod/services/update-service-params-schema"
import { GetByNameServiceSchema } from "../../zod/services/get-by-name-service-params-schema"

export class PrismaServiceRepository implements ServiceRepositoryInterface {

    constructor (private readonly prisma: PrismaClient){}
  
    async create (params: CreateServiceRequestParams): Promise<Service | null> {
      await this.assertGallery(params.venueId, params.gallery);
      return await this.prisma.service.create({
        data:{
          ...params,
        },
      })
    }
  
   async update (reference: UpdateServiceRequestParams): Promise<Service  | null> {
      if (reference.data.gallery) {
        const service = await this.getById(reference.serviceId);
        if (!service) return null;
        await this.assertGallery(service.venueId, reference.data.gallery);
      }
      return await this.prisma.service.update({
        where:{
          id: reference.serviceId
        },
        data:{
          ...reference.data
        }
      })
    } 

    async getByVenueId (reference: string): Promise<Service [] | null> {
      return await this.prisma.service.findMany({
        where:{
          venueId: reference
        }
      })
    }

    async getById (reference: string): Promise<Service | null> {
      return await this.prisma.service.findFirst({
        where:{
          id: reference
        }
      })
    }

    async getByName ({name,venueId}: GetByNameServiceSchema): Promise<Service | null> {
      return await this.prisma.service.findFirst({
        where:{
          name,
          venueId
        }
      })
    }

    async listForQuote(venueId: string, serviceIds: string[], retainedIds: string[] = []): Promise<ServiceForQuote[]> {
      if (!serviceIds.length) return []
      const rows = await this.prisma.service.findMany({
        where: {
          venueId,
          id: { in: serviceIds },
          OR: [{ archivedAt: null }, { id: { in: retainedIds } }],
        },
        select: {
          id: true,
          venueId: true,
          name: true,
          price: true,
          pricingType: true,
          menu: true,
          gallery: true,
        },
      })
      return rows.map((row) => ({
        id: row.id,
        venueId: row.venueId,
        name: row.name,
        price: row.price,
        pricingType: row.pricingType,
        menu: row.menu,
        gallery: row.gallery,
      }))
    }

    async delete (reference: string): Promise<Service | null> {
      return await this.prisma.service.update({
        where: { id: reference },
        data: { archivedAt: new Date() },
      })
    }

    async assertGallery(venueId: string, gallery: CreateServiceRequestParams["gallery"]) {
      if (!gallery?.length) return;
      const files = await this.prisma.serviceArtwork.findMany({
        where: { venueId, id: { in: gallery.map((entry) => entry.id) }, deletingAt: null },
        select: { id: true, mimeType: true },
      });
      const types = new Map(files.map((file) => [file.id, file.mimeType]));
      if (gallery.some((entry) => types.get(entry.id) !== entry.mimeType)) {
        throw new HttpBadRequestError("Uma das artes não pertence a este espaço.");
      }
      const linked = await this.prisma.serviceArtwork.updateMany({
        where: { venueId, id: { in: gallery.map((entry) => entry.id) }, deletingAt: null },
        data: { linkedAt: new Date() },
      });
      if (linked.count !== gallery.length) throw new HttpBadRequestError("Uma das artes expirou. Envie o arquivo novamente.");
    }

    async listApprovedServiceLinks(venueId: string) {
      return await this.prisma.proposalService.findMany({
        where: {
          proposal: { venueId, approved: true },
          service: { venueId },
        },
        select: { serviceId: true, proposalId: true },
      })
    }

    async list ({venueId,name}: ListServiceRequestQuerySchema): Promise<Service[] | null> {
      return await this.prisma.service.findMany({
        where: {
          venueId,
          archivedAt: null,
          ...(name && {
            name: {
              contains: name
            }
          }),
        },
      })
    }
  }
