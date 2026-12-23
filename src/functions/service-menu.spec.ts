import { describe, expect, it } from "vitest";
import { assertMenuPhotos, identifyMenu, proposalServiceComposition, publicServiceComposition, readMenu } from "./service-menu";
import { serviceMenuSchema } from "../zod/services/service-menu-schema";

const imageId = "18075b20-55f1-4b66-bbf4-4132150971bd";
const sectionId = "b4ea7023-966b-4890-a65a-3be8b9907681";
const itemId = "ba8a467c-fc64-4e50-8e3e-6a5cb278b6d3";
const image = { id: imageId, mimeType: "image/webp" as const, caption: "Entrada", isPublic: true };
const catalog = { menu: [{ name: "Entradas", items: [{ name: "Croquete", photoArtworkId: imageId }] }], gallery: [image] };
const legacy = [{ name: "Entradas", items: [{ name: "Croquete" }, { name: "Bruschetta" }] }];
const stored = [{
    id: sectionId,
    name: "Entradas",
    items: [{ id: itemId, name: "Croquete", description: "Casquinha", photoArtworkId: imageId }],
}];

describe("composição dos cardápios de serviço", () => {
    it("lê nulo, vazio e legado sem IDs sem inventar composição", () => {
        expect(readMenu(null)).toBeUndefined();
        expect(readMenu(undefined)).toBeUndefined();
        expect(readMenu([])).toEqual([]);
        expect(serviceMenuSchema.parse([])).toEqual([]);
        expect(readMenu(legacy)).toEqual(legacy);
        expect(serviceMenuSchema.safeParse(legacy).success).toBe(true);
    });

    it("atribui IDs ao legado e preserva a identidade após reordenar", () => {
        const [section] = identifyMenu(legacy);
        expect(section.id).toMatch(/^[0-9a-f-]{36}$/i);
        expect(section.items.every((item) => item.id)).toBe(true);
        expect(serviceMenuSchema.safeParse([section]).success).toBe(true);
        expect(identifyMenu([{ ...section, items: [...section.items].reverse() }])[0].items[1].id).toBe(section.items[0].id);
        expect(serviceMenuSchema.safeParse([section, section]).success).toBe(false);
    });

    it("faz round-trip de snapshot gravado sem perder IDs, descrição ou foto", () => {
        const serialized = JSON.parse(JSON.stringify(stored));
        expect(readMenu(serialized)).toEqual(stored);
        expect(identifyMenu(serialized)).toEqual(stored);
        expect(publicServiceComposition(serialized, [image]).menu).toEqual(stored);
        expect(proposalServiceComposition({ menu: serialized, gallery: [image] }).menu).toEqual(stored);
    });

    it("aceita apenas foto de imagem vinculada à galeria e omite referência privada na projeção", () => {
        expect(() => assertMenuPhotos(catalog.menu, [{ ...image, mimeType: "application/pdf" }])).toThrow();
        expect(() => assertMenuPhotos(catalog.menu, [image])).not.toThrow();
        expect(publicServiceComposition(catalog.menu, [{ ...image, isPublic: false }])).toEqual({
            menu: [{ name: "Entradas", items: [{ name: "Croquete" }] }], gallery: [],
        });
        expect(publicServiceComposition(catalog.menu, catalog.gallery).menu).toEqual(catalog.menu);
    });

    it("mantém a cópia da outra opção e trata limpeza explícita como diferente da ausência", () => {
        const first = proposalServiceComposition(undefined, catalog);
        const second = proposalServiceComposition(undefined, catalog);
        const edited = proposalServiceComposition(first, catalog, [{ name: "Entradas", items: [{ name: "Mini quiche" }] }]);
        expect(edited.menu?.[0].items[0]).toEqual(expect.objectContaining({ name: "Mini quiche" }));
        expect(second.menu?.[0].items[0]).toEqual({ name: "Croquete", photoArtworkId: imageId });
        expect(catalog.menu[0].items[0].name).toBe("Croquete");
        expect(proposalServiceComposition(first, catalog, []).menu).toEqual([]);
        expect(proposalServiceComposition({ menu: null }, catalog).menu).toEqual(catalog.menu);
        expect(proposalServiceComposition(undefined, catalog).menu).toEqual(catalog.menu);
        expect(proposalServiceComposition({ menu: [] }, catalog).menu).toEqual([]);
    });
});
