import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { rejectUnpublishedAnonymousRental } from "../proposal/rental-pricing";
import { publicCategoriesAreChoosable, sellerCommissionSettings } from "../sellers/seller-incentives";
import {
    categoryPatchChangesPricing, createRentalCategory, inheritedCategoryPublicEnabled, visiblePublicChoices,
} from "./rental-categories";

const migration = readFileSync("prisma/migrations/20261216145500_rental_category_public_enabled/migration.sql", "utf8");

describe("publicação por categoria", () => {
    it("herda o boolean do espaço só nas categorias ativas", () => {
        expect(inheritedCategoryPublicEnabled(true, null)).toBe(true);
        expect(inheritedCategoryPublicEnabled(false, null)).toBe(false);
        expect(inheritedCategoryPublicEnabled(true, new Date())).toBe(false);
        expect(migration).toContain("ADD COLUMN `publicEnabled` BOOLEAN NOT NULL DEFAULT false");
        expect(migration).toContain("SET category.`publicEnabled` = 1");
        expect(migration).toContain("`venue`.`rentalCategoriesPublicEnabled` = 1");
        expect(migration).toContain("category.`archivedAt` IS NULL");
    });

    it("omite a categoria desligada e ignora o boolean do espaço", () => {
        const event = { id: "event", name: "Eventos", publicEnabled: true, usesCurrentPricing: true };
        const film = { id: "film", name: "Filmagem", publicEnabled: false, usesCurrentPricing: false };
        expect(visiblePublicChoices([event, film])).toEqual([{ id: "event", name: "Eventos" }]);
        expect(visiblePublicChoices([event, { ...film, publicEnabled: true }])).toEqual([
            { id: "event", name: "Eventos" },
            { id: "film", name: "Filmagem" },
        ]);
    });

    it("criação anônima recusa categoria desligada e a autenticada segue", () => {
        expect(() => rejectUnpublishedAnonymousRental(null, "film", { publicEnabled: false }))
            .toThrow(HttpResourceNotFoundError);
        expect(() => rejectUnpublishedAnonymousRental(null, "film", null)).toThrow(/Categoria disponível nao encontrado/);
        expect(() => rejectUnpublishedAnonymousRental("user", "film", { publicEnabled: false })).not.toThrow();
        expect(() => rejectUnpublishedAnonymousRental(null, undefined, { publicEnabled: false })).not.toThrow();
    });

    it("publicar a categoria não revalida preço, unidade, tipo, agenda nem duração", () => {
        expect(categoryPatchChangesPricing({ publicEnabled: true })).toBe(false);
        expect(categoryPatchChangesPricing({ name: "Filmagem" })).toBe(false);
        expect(categoryPatchChangesPricing({})).toBe(false);
        expect(categoryPatchChangesPricing({ rateCents: 1000 })).toBe(true);
        expect(categoryPatchChangesPricing({ unit: "PER_HOUR" })).toBe(true);
        expect(categoryPatchChangesPricing({ stay: true })).toBe(true);
        expect(categoryPatchChangesPricing({ proposalType: "EVENT" })).toBe(true);
        expect(categoryPatchChangesPricing({ minimumMinutes: 60 })).toBe(true);
        expect(categoryPatchChangesPricing({ publicEnabled: true }, [1, 2, 3, 4])).toBe(true);
        expect(categoryPatchChangesPricing({ publicEnabled: true, rateCents: 1000 })).toBe(true);
    });

    it("categoria nova não recebe publicEnabled no cadastro", () => {
        const parsed = createRentalCategory.parse({
            name: "Filmagem", proposalType: "PRODUCTION", unit: "PER_HOUR", stay: false,
            rateCents: 10000, minimumCents: null, minimumMinutes: 60, weekdays: [1, 2, 3, 4],
            publicEnabled: true,
        });
        expect(parsed).not.toHaveProperty("publicEnabled");
    });

    it("duas categorias publicadas liberam a escolha no aviso do vendedor", async () => {
        const categories = [
            { id: "event", name: "Eventos", publicEnabled: true },
            { id: "film", name: "Filmagem", publicEnabled: false },
        ];
        expect(publicCategoriesAreChoosable(categories)).toBe(false);
        expect(publicCategoriesAreChoosable(categories.map((item) => ({ ...item, publicEnabled: true })))).toBe(true);
        const settings = await sellerCommissionSettings({
            venueRentalCategory: { findMany: async () => categories },
            sellerIncentiveVersion: { findMany: async () => [] },
            partnership: { findMany: async () => [] },
            venue: { findUnique: async () => { throw new Error("nao ler o flag do espaco"); } },
        } as never, "venue");
        expect(settings.categories).toEqual(categories);
        expect(settings.publicCategoriesEnabled).toBe(false);
    });
});
