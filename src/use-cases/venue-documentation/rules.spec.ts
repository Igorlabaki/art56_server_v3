import { describe, expect, it } from "vitest";
import { nameFields, nameSearch } from "./rules";

describe("regras da Documentação", () => {
    it("normaliza o nome e recusa separadores", () => {
        expect(nameFields("  Notas fiscais  ", 120)).toEqual({ name: "Notas fiscais", nameKey: "notas fiscais" });
        expect(() => nameFields("pasta/filho", 120)).toThrow();
        expect(() => nameFields("arquivo\\filho", 180)).toThrow();
    });

    it("busca por prefixo de termos no nome", () => {
        expect(nameSearch("Nota Fiscal")).toEqual({
            AND: [
                { OR: [{ nameKey: { startsWith: "nota" } }, { nameKey: { contains: " nota" } }] },
                { OR: [{ nameKey: { startsWith: "fiscal" } }, { nameKey: { contains: " fiscal" } }] },
            ],
        });
    });
});
