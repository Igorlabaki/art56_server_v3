import { Prisma, PrismaClient, Service } from "@prisma/client"
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { ServiceRepositoryInterface } from "../interface/service-repository-interface"
import { ServiceForQuote } from "../../functions/quote-service-lines"
import { CreateServiceRequestParams } from "../../zod/services/create-service-params-schema"
import { ListServiceRequestQuerySchema } from "../../zod/services/list-service-query-schema"
import { UpdateServiceRequestParams } from "../../zod/services/update-service-params-schema"
import { GetByNameServiceSchema } from "../../zod/services/get-by-name-service-params-schema"
import { assertMenuPhotos, identifyMenu, readGallery, readMenu } from "../../functions/service-menu";
import { catalogServiceState, catalogServiceVersion } from "../../functions/service-catalog-version";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";

export class PrismaServiceRepository implements ServiceRepositoryInterface {

    constructor (private readonly prisma: PrismaClient){}
  
    async create (params: CreateServiceRequestParams): Promise<Service | null> {
      assertMenuPhotos(params.menu, params.gallery ?? []);
      const write = async (db: Prisma.TransactionClient | PrismaClient) => {
        await this.assertGallery(params.venueId, params.gallery, undefined, db);
        return db.service.create({
          data: { ...params, ...(params.menu ? { menu: identifyMenu(params.menu) } : {}) },
        });
      };
      return params.gallery?.length ? this.prisma.$transaction(write) : write(this.prisma);
    }
  
   async update (reference: UpdateServiceRequestParams): Promise<Service  | null> {
      const change = reference.data;
      const needsSnapshot = reference.expectedVersion || change.menu !== undefined || change.gallery !== undefined;
      const conflict = () => new HttpConflictError("O serviço foi alterado. Recarregue antes de salvar.", true);
      const write = async (db: Prisma.TransactionClient | PrismaClient) => {
        const current = needsSnapshot ? await db.service.findUnique({ where: { id: reference.serviceId } }) : null;
        if (needsSnapshot && !current) return null;
        if (current && (current.archivedAt || (reference.expectedVersion && reference.expectedVersion !== catalogServiceVersion(current)))) {
          throw conflict();
        }
        if (current && (change.menu !== undefined || change.gallery !== undefined)) {
          assertMenuPhotos(change.menu ?? readMenu(current.menu), change.gallery ?? readGallery(current.gallery) ?? []);
          await this.assertGallery(current.venueId, change.gallery, undefined, db);
        }
        return db.service.update({
          where: { id: reference.serviceId, ...(current ? catalogServiceState(current) : {}) },
          data: { ...change, ...(change.menu ? { menu: identifyMenu(change.menu) } : {}) },
        });
      };
      try {
        return await (change.gallery?.length ? this.prisma.$transaction(write) : write(this.prisma));
      } catch (error) {
        if (needsSnapshot && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") throw conflict();
        throw error;
      }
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

    async validateGallery(venueId: string, gallery: CreateServiceRequestParams["gallery"], proposalId?: string,
      db: Prisma.TransactionClient | PrismaClient = this.prisma) {
      if (!gallery?.length) return;
      const scope = {
        venueId,
        id: { in: gallery.map((entry) => entry.id) },
        deletingAt: null,
        OR: [{ uploadContext: null }, { uploadContext: "catalog" }, ...(proposalId ? [{ uploadContext: proposalId }] : [])],
      };
      const files = await db.serviceArtwork.findMany({
        where: scope,
        select: { id: true, mimeType: true },
      });
      const types = new Map(files.map((file) => [file.id, file.mimeType]));
      if (gallery.some((entry) => types.get(entry.id) !== entry.mimeType)) {
        throw new HttpBadRequestError("Uma das artes não pertence a este espaço.");
      }
      return scope;
    }

    async assertGallery(venueId: string, gallery: CreateServiceRequestParams["gallery"], proposalId?: string,
      db: Prisma.TransactionClient | PrismaClient = this.prisma) {
      const scope = await this.validateGallery(venueId, gallery, proposalId, db);
      if (!scope || !gallery) return;
      const linked = await db.serviceArtwork.updateMany({
        where: scope,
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
