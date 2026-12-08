import { Request, Response, Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { handleErrors } from "../errors/error-handler";
import { AuthenticatedRequest } from "../types/authenticated-request";
import prisma from "../services/prisma-client";
import { PrismaVenueRepository } from "../repositories/in-prisma/venue-in-prisma-repository";
import { PrismaUserVenuePermissionRepository } from "../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { VenuePriceAuthorizer } from "../use-cases/minimum-price-period/venue-price-authorizer";
import { ProposalQuoteAuthorizer } from "../use-cases/proposal/proposal-quote-authorizer";
import {
    addRentalCategory, createRentalCategory, editRentalCategory, listRentalCategories,
    patchRentalCategory, rentalChoices, rentalPublicSetting, setPublicRentalCategories,
} from "../use-cases/venue/rental-categories";

const venueRepository = new PrismaVenueRepository(prisma);
const permissions = new PrismaUserVenuePermissionRepository(prisma);
const pricing = new VenuePriceAuthorizer(venueRepository, permissions);
const proposals = new ProposalQuoteAuthorizer(venueRepository, permissions);
const user = (req: Request) => (req as AuthenticatedRequest).user.id;

export const rentalCategoryRoutes = Router();

function respond(handler: (req: Request) => Promise<unknown>, status = 200) {
    return async (req: Request, res: Response) => {
        try {
            res.status(status).json({ data: await handler(req) });
        } catch (error) {
            const { statusCode, body } = handleErrors(error);
            res.status(statusCode).json(statusCode === 500 ? { message: "Não foi possível carregar ou salvar as categorias." } : body);
        }
    };
}

rentalCategoryRoutes.get("/:venueId/rental-categories/public", respond(async ({ params }) => {
    const venue = await prisma.venue.findUnique({ where: { id: params.venueId } });
    if (!venue?.rentalCategoriesPublicEnabled) return [];
    return (await rentalChoices(venue)).map(({ usesCurrentPricing, ...category }) => category);
}));

rentalCategoryRoutes.get("/:venueId/rental-categories/choices", ensureAuthenticate, respond(async (req) => {
    const venue = await proposals.assert(user(req), req.params.venueId, undefined, [
        "VIEW_VENUE_PROPOSALS", "EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO", "VIEW_VENUE_PRICES", "EDIT_VENUE_PRICES",
    ]);
    const source = await prisma.venue.findUniqueOrThrow({ where: { id: venue.id } });
    return rentalChoices(source);
}));

rentalCategoryRoutes.get("/:venueId/rental-categories", ensureAuthenticate, respond(async (req) => {
    const venue = await pricing.assert(user(req), req.params.venueId, "VIEW_VENUE_PRICES");
    return listRentalCategories(venue);
}));

rentalCategoryRoutes.post("/:venueId/rental-categories", ensureAuthenticate, respond(async (req) => {
    const venue = await pricing.assert(user(req), req.params.venueId, "EDIT_VENUE_PRICES");
    const category = await addRentalCategory(venue.id, createRentalCategory.parse(req.body));
    console.info("rental-category.create", { venueId: venue.id, userId: user(req), categoryId: category?.id });
    return category;
}, 201));

rentalCategoryRoutes.put("/:venueId/rental-categories/public", ensureAuthenticate, respond(async (req) => {
    const venue = await pricing.assert(user(req), req.params.venueId, "EDIT_VENUE_PRICES");
    const { enabled } = rentalPublicSetting.parse(req.body);
    await setPublicRentalCategories(venue.id, enabled);
    return { enabled };
}));

rentalCategoryRoutes.patch("/:venueId/rental-categories/:categoryId", ensureAuthenticate, respond(async (req) => {
    const venue = await pricing.assert(user(req), req.params.venueId, "EDIT_VENUE_PRICES");
    const category = await editRentalCategory(venue.id, req.params.categoryId, patchRentalCategory.parse(req.body));
    console.info("rental-category.update", { venueId: venue.id, userId: user(req), categoryId: category.id });
    return category;
}));
