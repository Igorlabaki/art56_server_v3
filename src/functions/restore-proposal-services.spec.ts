import { describe, expect, it } from "vitest";
import { planProposalServiceRestore, restoreCopyFromSnapshot, RestoreProposalSource, StoredServiceLine } from "./restore-proposal-services";

const limpeza = {
  serviceId: "limpeza",
  pricingType: "FIXED",
  unitPrice: 300,
  quantity: 1,
  courtesyQuantity: 0,
  amount: 300,
};

const source = (patch: Partial<RestoreProposalSource> = {}): RestoreProposalSource => ({
  proposalId: "p1",
  selectedOptionId: null,
  publishedRevision: 2,
  published: [],
  acceptances: [],
  currentLines: [],
  catalogServiceIds: ["limpeza", "som"],
  ...patch,
});

describe("planProposalServiceRestore", () => {
  it("selecionada usa o aceite da publishedRevision", () => {
    const plan = planProposalServiceRestore(source({
      selectedOptionId: "opt-a",
      acceptances: [{ optionId: "opt-a", revision: 2, services: [limpeza] }],
      published: [{ id: "opt-a", services: [{ ...limpeza, amount: 1, unitPrice: 1 }] }],
    }));
    expect(plan.insert).toEqual([limpeza]);
    expect(plan.skipped).toBeNull();
  });

  it("sem aceite da revisao usa a publicada com o mesmo id", () => {
    const plan = planProposalServiceRestore(source({
      selectedOptionId: "opt-a",
      acceptances: [{ optionId: "opt-a", revision: 1, services: [{ ...limpeza, amount: 1 }] }],
      published: [{ id: "opt-a", services: [limpeza] }],
    }));
    expect(plan.insert[0].amount).toBe(300);
  });

  it("sem selecao e uma publicada usa essa", () => {
    const plan = planProposalServiceRestore(source({
      published: [{ id: "unica", services: [limpeza] }],
    }));
    expect(plan.insert).toEqual([limpeza]);
  });

  it("varias publicadas sem selecao ou sem opcao pula o orcamento", () => {
    const many = planProposalServiceRestore(source({
      published: [
        { id: "a", services: [limpeza] },
        { id: "b", services: [limpeza] },
      ],
    }));
    const none = planProposalServiceRestore(source());
    expect(many).toMatchObject({ skipped: "varias-opcoes", insert: [], complete: [] });
    expect(none).toMatchObject({ skipped: "sem-copia", insert: [], complete: [] });
  });

  it("servico ausente entra e servico que ja tem amount nao entra de novo", () => {
    const plan = planProposalServiceRestore(source({
      published: [{ id: "unica", services: [limpeza, { ...limpeza, serviceId: "som", unitPrice: 250, amount: 250 }] }],
      currentLines: [{ id: "linha-som", serviceId: "som", amount: 250 }],
    }));
    expect(plan.insert.map((line) => line.serviceId)).toEqual(["limpeza"]);
    expect(plan.complete).toEqual([]);
    expect(plan.insert[0].unitPrice).toBe(300);
  });

  it("linha sem amount e copia com numero completa sem segunda linha", () => {
    const plan = planProposalServiceRestore(source({
      published: [{ id: "unica", services: [limpeza, { ...limpeza, amount: 0 }] }],
      currentLines: [{ id: "linha-limpeza", serviceId: "limpeza", amount: null }],
    }));
    expect(plan.insert).toEqual([]);
    expect(plan.complete).toEqual([{
      lineId: "linha-limpeza",
      amount: 300,
      unitPrice: 300,
      quantity: 1,
      pricingType: "FIXED",
      courtesyQuantity: 0,
    }]);
  });

  it("serviceId fora do catalogo e pulado", () => {
    const plan = planProposalServiceRestore(source({
      published: [{ id: "unica", services: [{ ...limpeza, serviceId: "apagado" }, limpeza] }],
      catalogServiceIds: ["limpeza"],
    }));
    expect(plan.skippedServiceIds).toEqual(["apagado"]);
    expect(plan.insert.map((line) => line.serviceId)).toEqual(["limpeza"]);
  });

  it("o mesmo plano sobre o resultado nao pede nova insercao", () => {
    const base = source({ published: [{ id: "unica", services: [limpeza] }] });
    const inserted = planProposalServiceRestore(base);
    const afterInsert = planProposalServiceRestore({
      ...base,
      currentLines: [{ id: "nova", serviceId: "limpeza", amount: inserted.insert[0].amount ?? null }],
    });
    const completed = planProposalServiceRestore({
      ...base,
      currentLines: [{ id: "linha-limpeza", serviceId: "limpeza", amount: null }],
    });
    const afterComplete = planProposalServiceRestore({
      ...base,
      currentLines: [{ id: completed.complete[0].lineId, serviceId: "limpeza", amount: completed.complete[0].amount }],
    });
    expect(afterInsert.insert).toEqual([]);
    expect(afterInsert.complete).toEqual([]);
    expect(afterComplete.insert).toEqual([]);
    expect(afterComplete.complete).toEqual([]);
  });

  it("le o id e o preco do snapshot gravado na opcao", () => {
    const copy = restoreCopyFromSnapshot({
      input: { id: "opt-a" },
      services: [{ ...limpeza, name: "Limpeza", imageUrl: null }],
    });
    expect(copy).toEqual({ id: "opt-a", services: [limpeza] });
  });
});
