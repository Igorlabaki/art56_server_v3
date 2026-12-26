import { detach, lockExpense } from "../../use-cases/tasks/links"
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error"
import { Prisma, PrismaClient, Expense } from "@prisma/client"
import { CreateExpenseRequestParams } from "../../zod/expense/create-expense-params-schema"
import { ExpenseRepositoryInterface } from "../interface/expense-repository-interface"
import { UpdateExpenseRequestParams } from "../../zod/expense/update-expense-params-schema"
import { ListExpenseRequestQuerySchema } from "../../zod/expense/list-expense-query-schema"
import { AnalysisExpenseRequestParamSchema } from "../../zod/expense/analysis-expense-param-schema"
import { reportYearRange } from "../../functions/report-year-range"
import { AdsExpenseRow } from "../../functions/report-ads"
import { SimulatorExpenseReportRow } from "../interface/expense-repository-interface"
import { auditRequestActorId, proposalAuditRequested } from "../../use-cases/venue-audit/proposal-audit"
import { appendVenueAudit, type AuditChange } from "../../use-cases/venue-audit/store"

async function auditExpense(tx: Prisma.TransactionClient, before: Expense | null, after: Expense | null) {
  const actorId = auditRequestActorId();
  const expense = after ?? before;
  if (!actorId || !expense) return;
  const snapshot = (row: Expense | null) => ({
    amountCents: row ? Math.round(row.amount * 100) : null,
    expenseDate: row?.paymentDate?.toISOString() ?? null,
    expenseCategory: row?.category ?? null,
    expenseType: row?.type ?? null,
    recurring: row?.recurring ?? null,
    trafficSource: row?.trafficSource ?? null,
  });
  const previous = snapshot(before);
  const next = snapshot(after);
  const changes: AuditChange[] = (Object.keys(next) as Array<keyof typeof next>)
    .filter((field) => previous[field] !== next[field])
    .map((field) => ({ field, before: previous[field], after: next[field] }));
  if (before && after && before.name !== after.name) changes.push({ field: "nameChanged", before: null, after: true });
  if (before && after && before.description !== after.description) changes.push({ field: "descriptionChanged", before: null, after: true });
  if (!changes.length) return;
  await appendVenueAudit(tx, {
    venueId: expense.venueId, actorId, category: "EXPENSES", origin: "PANEL",
    action: !before ? "EXPENSE_CREATED" : !after ? "EXPENSE_DELETED" : "EXPENSE_UPDATED",
    resourceType: "EXPENSE", resourceId: expense.id, changes,
  });
}

export class PrismaExpenseRepository implements ExpenseRepositoryInterface {

    constructor (private readonly prisma: PrismaClient, private readonly actor = "system"){}
  
    async create (params: CreateExpenseRequestParams): Promise<Expense | null> {
      const {paymentDate, ...rest} = params;
      const write = (db: Prisma.TransactionClient) => db.expense.create({
        data:{
          ...(paymentDate && {
            paymentDate
          }),
          ...rest,
        },
      });
      if (!proposalAuditRequested()) return write(this.prisma);
      return this.prisma.$transaction(async (tx) => {
        const saved = await write(tx);
        await auditExpense(tx, null, saved);
        return saved;
      });
    }
  
   async update (reference: UpdateExpenseRequestParams): Promise<Expense  | null> {
    const {data} = reference;
    const {paymentDate, ...rest} = data;

      return this.prisma.$transaction(async tx=>{
        await lockExpense(tx,reference.expenseId)
        const linked=await tx.taskExpense.findUnique({where:{expenseId:reference.expenseId}})
        if(linked && (data.recurring || paymentDate==="" || (data.amount!==undefined && data.amount<=0))){
          throw new HttpBadRequestError("Despesa vinculada a uma tarefa. Mantenha valor positivo, data e pagamento avulso ou desvincule primeiro.")
        }
        const before = proposalAuditRequested() ? await tx.expense.findUnique({ where: { id: reference.expenseId } }) : null;
        const saved = await tx.expense.update({where:{id:reference.expenseId},data:{...rest,...(paymentDate?{paymentDate}:{})}})
        if (before) await auditExpense(tx, before, saved);
        return saved;
      },{isolationLevel:"ReadCommitted"})
    }

    async getByVenueId (reference: string): Promise<Expense [] | null> {
      return await this.prisma.expense.findMany({
        where:{
          venueId: reference
        }
      })
    }

    async getById (reference: string): Promise<Expense | null> {
      return await this.prisma.expense.findFirst({
        where:{
          id: reference
        }
      })
    }

    async getByName ({name,venueId}: {venueId:string, name: string}): Promise<Expense | null> {
      return await this.prisma.expense.findFirst({
        where:{
          name: name,
          venueId: venueId
        }
      })
    }

    async delete (reference: string): Promise<Expense | null> {

      return this.prisma.$transaction(async tx=>{
        await lockExpense(tx,reference)
        await detach(tx,reference,this.actor)
        const deleted = await tx.expense.delete({where:{id:reference}})
        await auditExpense(tx, deleted, null);
        return deleted;
      },{isolationLevel:"ReadCommitted"})
    }

    async list ({venueId,name}: ListExpenseRequestQuerySchema): Promise<Expense[] | null> {
      return await this.prisma.expense.findMany({
        where: {
          venueId,
          ...(name && {
            name: {
              contains: name
            }
          }),
        },
      })
    }

    async analyze({venueId,year,month}:AnalysisExpenseRequestParamSchema): Promise<Expense[] | null> {
      return await this.prisma.expense.findMany({
        where: {
          venueId,
          OR: [
            {
              recurring: true, // Todos os recorrentes (independente do ano)
            },
            {
              recurring: false, // Somente os não recorrentes do ano escolhido
              paymentDate: month ? {
                gte: new Date(Date.UTC(Number(year), month - 1, 1)),
                lt: new Date(Date.UTC(Number(year), month, 1)),
              } : reportYearRange(Number(year)),
            },
          ],
        },
      });
    }

    async advertisingRows(venueId: string): Promise<AdsExpenseRow[]> {
      return await this.prisma.expense.findMany({
        where: { venueId, category: "ADVERTISING" },
        select: { amount: true, type: true, recurring: true, paymentDate: true, createdAt: true, trafficSource: true },
      })
    }

    async simulatorExpenseRows(venueId: string): Promise<SimulatorExpenseReportRow[]> {
      return await this.prisma.expense.findMany({
        where: { venueId },
        select: { amount: true, type: true, recurring: true, paymentDate: true },
      })
    }
  }
