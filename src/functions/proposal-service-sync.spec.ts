import { describe, expect, it, vi } from "vitest";
import { PrismaProposalRepository } from "../repositories/in-prisma/proposal-in-prisma-repository";
import { proposalServiceWrite, syncProposalServiceIds } from "./proposal-service-sync";

const proposalId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

describe("proposalServiceWrite", () => {
  it("sem serviceIds e sem serviceLines preserva", () => {
    expect(proposalServiceWrite(undefined, false)).toEqual({ kind: "preserve" });
  });

  it("serviceIds vazio sincroniza para limpar", () => {
    expect(proposalServiceWrite([], false)).toEqual({ kind: "sync" });
    expect(syncProposalServiceIds(["limpeza", "som"], [])).toEqual({
      connect: [],
      disconnect: ["limpeza", "som"],
    });
  });

  it("conecta o id novo e remove o que ficou de fora", () => {
    expect(syncProposalServiceIds(["limpeza", "som"], ["limpeza", "seguranca"])).toEqual({
      connect: ["seguranca"],
      disconnect: ["som"],
    });
  });

  it("serviceLines substitui mesmo com serviceIds junto", () => {
    expect(proposalServiceWrite(["limpeza"], true)).toEqual({ kind: "replace" });
  });
});

describe("PrismaProposalRepository update parcial", () => {
  it("approved ou amountPaid nao incluem proposalServices", async () => {
    const update = vi.fn().mockResolvedValue({ id: proposalId });
    const findUnique = vi.fn();
    const repository = new PrismaProposalRepository({ proposal: { update, findUnique } } as never);

    await repository.update({ proposalId, data: { approved: true } });
    await repository.update({ proposalId, data: { amountPaid: 150 } });

    expect(findUnique).not.toHaveBeenCalled();
    expect(update).toHaveBeenNthCalledWith(1, {
      where: { id: proposalId },
      data: { approved: true },
    });
    expect(update).toHaveBeenNthCalledWith(2, {
      where: { id: proposalId },
      data: { amountPaid: 150 },
    });
  });

  it("updateServices sem lista nao grava", async () => {
    const update = vi.fn();
    const findUnique = vi.fn().mockResolvedValue({ id: proposalId });
    const repository = new PrismaProposalRepository({ proposal: { update, findUnique } } as never);

    await repository.updateServices({ proposalId });

    expect(update).not.toHaveBeenCalled();
    expect(findUnique).toHaveBeenCalledWith({ where: { id: proposalId } });
  });
});
