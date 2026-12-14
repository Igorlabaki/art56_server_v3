import { describe, expect, it } from "vitest";
import { sellerSpaceVenueSelect, toSellerSpaceItem } from "./seller-space-card";

describe("card do espaço do vendedor", () => {
    it("pede slogan e cores, e não pede evento", () => {
        expect(sellerSpaceVenueSelect).toEqual({
            id: true,
            name: true,
            logoUrl: true,
            slogan: true,
            proposalPrimaryColor: true,
            proposalSecondaryColor: true,
            proposalTextColor: true,
        });
        expect(sellerSpaceVenueSelect).not.toHaveProperty("DateEvent");
    });

    it("devolve a marca da casa para o card", () => {
        expect(toSellerSpaceItem({
            id: "venue-1",
            name: "AR756",
            logoUrl: "https://cdn.example/ar756.webp",
            slogan: "O OASIS URBANO",
            proposalPrimaryColor: "#111315",
            proposalSecondaryColor: "#ffffff",
            proposalTextColor: "#f7f7f5",
        })).toEqual({
            venueId: "venue-1",
            name: "AR756",
            logoUrl: "https://cdn.example/ar756.webp",
            slogan: "O OASIS URBANO",
            proposalPrimaryColor: "#111315",
            proposalSecondaryColor: "#ffffff",
            proposalTextColor: "#f7f7f5",
        });
    });
});
