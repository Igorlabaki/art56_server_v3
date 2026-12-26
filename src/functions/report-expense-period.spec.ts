import { expect, it, vi } from "vitest"
import { PrismaClient } from "@prisma/client"
import { PrismaExpenseRepository } from "../repositories/in-prisma/expense-in-prisma-repository"
import { analysisExpenseRequestParamSchema as schema } from "../zod/expense/analysis-expense-param-schema"

it.each([
  [undefined, "2026-01-01", "2027-01-01"],
  ["3", "2026-03-01", "2026-04-01"],
  ["12", "2026-12-01", "2027-01-01"],
])("filtra avulsas no período e inclui recorrentes, mês %s", async (month, start, end) => {
  const findMany = vi.fn().mockResolvedValue([])
  const repository = new PrismaExpenseRepository({ expense: { findMany } } as unknown as PrismaClient)
  await repository.analyze(schema.parse({ venueId: "venue", year: "2026", month }))
  expect(findMany).toHaveBeenCalledWith({ where: {
    venueId: "venue",
    OR: [{ recurring: true }, {
      recurring: false, paymentDate: { gte: new Date(start!), lt: new Date(end!) }
    }]
  } })
})

it.each(["0", "13", "1.5"])("rejeita mês inválido %s", month => {
  expect(schema.safeParse({ venueId: "venue", year: "2026", month }).success).toBe(false)
})
