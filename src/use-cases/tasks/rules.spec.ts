import { describe, it, expect } from "vitest";
import { rights } from "./access";
import { fields, afterRemoval, outcome, localDay, fileType } from "./rules";
describe("tarefas", () => {
  it("exige título real e aceita estimativa zero", () => {
    expect(fields.parse({ title: " Portão ", estimate: 0 })).toEqual({
      title: "Portão",
      estimate: 0,
    });
    expect(fields.safeParse({ title: "  " }).success).toBe(false);
    expect(fields.safeParse({ title: "x", due: "2026-02-30" }).success).toBe(
      false,
    );
  });
  it("não transforma revisão em zero nem perde gastos na conclusão", () => {
    expect(outcome("REVIEW", 0)).toBe("REVIEW");
    expect(() => outcome("NONE", 1)).toThrow();
    expect(() => outcome("LINKED", 0)).toThrow();
    expect(afterRemoval(true, "LINKED", 0)).toBe("REVIEW");
    expect(afterRemoval(false, "LINKED", 0)).toBe("UNKNOWN");
    expect(afterRemoval(true, "LINKED", 1)).toBe("LINKED");
  });
  it("separa edição operacional, valores e edição financeira", () => {
    expect(rights("EDIT_VENUE_TASKS")).toMatchObject({
      edit: true,
      view: true,
      money: false,
      spend: false,
    });
    expect(rights("VIEW_VENUE_EXPENSES")).toMatchObject({
      view: false,
      money: true,
      spend: false,
    });
  });
  it("respeita virada do mês em São Paulo", () => {
    expect(localDay(new Date("2026-12-01T01:00Z"))).toBe("2026-11-30");
  });
  it("recusa HTML mesmo renomeado", () =>
    expect(() => fileType(Buffer.from("<html>"))).toThrow());
});
