import { describe, expect, it } from "vitest";
import { planRequiredServiceBackfill, RequiredCatalogService } from "./required-service-backfill";

const catalog: RequiredCatalogService[] = [
  { id: "limpeza", name: "Limpeza", price: 300, pricingType: "FIXED", rpaRequired: true, rpaMinPeople: 1 },
  { id: "recepcao", name: "Recepcionista", price: 300, pricingType: "FIXED", rpaRequired: true, rpaMinPeople: 30 },
  { id: "seguranca", name: "Seguranca", price: 300, pricingType: "FIXED", rpaRequired: true, rpaMinPeople: 50 },
  { id: "led", name: "Painel de Led", price: 250, pricingType: "PER_HOUR", rpaRequired: false, rpaMinPeople: null },
];

describe("planRequiredServiceBackfill", () => {
  it("marca Limpeza a partir de 1, Recepcionista a partir de 30 e Seguranca a partir de 50", () => {
    const inserts = planRequiredServiceBackfill([
      { id: "poucos", guestNumber: 10, serviceIds: [] },
      { id: "medios", guestNumber: 40, serviceIds: [] },
      { id: "lotado", guestNumber: 80, serviceIds: [] },
    ], catalog);
    expect(inserts.filter((line) => line.proposalId === "poucos").map((line) => line.name)).toEqual(["Limpeza"]);
    expect(inserts.filter((line) => line.proposalId === "medios").map((line) => line.name)).toEqual(["Limpeza", "Recepcionista"]);
    expect(inserts.filter((line) => line.proposalId === "lotado").map((line) => line.name)).toEqual(["Limpeza", "Recepcionista", "Seguranca"]);
  });

  it("nao recoloca servico que ja esta no orcamento e ignora o que nao e obrigatorio", () => {
    const inserts = planRequiredServiceBackfill([
      { id: "ja-tem", guestNumber: 80, serviceIds: ["limpeza"] },
    ], catalog);
    expect(inserts.map((line) => line.name)).toEqual(["Recepcionista", "Seguranca"]);
    expect(inserts.every((line) => line.amount === 300 && line.quantity === 1 && line.courtesyQuantity === 0)).toBe(true);
  });

  it("convidado abaixo do minimo nao ganha o servico", () => {
    const inserts = planRequiredServiceBackfill([
      { id: "zero", guestNumber: 0, serviceIds: [] },
    ], catalog);
    expect(inserts).toEqual([]);
  });
});
