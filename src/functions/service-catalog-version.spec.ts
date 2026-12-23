import { describe, expect, it } from "vitest";
import { catalogServiceVersion } from "./service-catalog-version";

const base = {
    id: "svc",
    name: "Buffet",
    price: 145,
    pricingType: "PER_PERSON",
    description: "Entradas",
    photoId: null,
    imageUrl: null,
    venueId: "venue",
    rpaRequired: false,
    rpaMinPeople: null,
    warnWhenTeamMissing: false,
    archivedAt: null,
    menu: [{ name: "Entradas", items: [{ name: "Croquete" }] }],
    gallery: [],
};

describe("versão otimista do catálogo", () => {
    it("muda quando a composição gravada muda e permanece estável no mesmo estado", () => {
        const first = catalogServiceVersion(base as never);
        expect(catalogServiceVersion(base as never)).toBe(first);
        expect(catalogServiceVersion({ ...base, menu: [{ name: "Entradas", items: [{ name: "Quiche" }] }] } as never)).not.toBe(first);
    });
});
