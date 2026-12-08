import { describe, expect, it } from "vitest";
import { countDistinctApprovedProposals } from "./contracted-service-counts";

describe("propostas aprovadas distintas por servico", () => {
  it("conta duas linhas da mesma proposta uma vez", () => {
    const counts = countDistinctApprovedProposals([
      { serviceId: "limpeza", proposalId: "p1" },
      { serviceId: "limpeza", proposalId: "p1" },
      { serviceId: "limpeza", proposalId: "p2" },
    ]);
    expect(counts.get("limpeza")).toBe(2);
  });
});
