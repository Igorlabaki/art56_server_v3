import { detach, lockExpense } from "../../use-cases/tasks/links"
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error"
import { PrismaClient, Expense } from "@prisma/client"
import { CreateExpenseRequestParams } from "../../zod/expense/create-expense-params-schema"
import { ExpenseRepositoryInterface } from "../interface/expense-repository-interface"
import { UpdateExpenseRequestParams } from "../../zod/expense/update-expense-params-schema"
import { ListExpenseRequestQuerySchema } from "../../zod/expense/list-expense-query-schema"
import { AnalysisExpenseRequestParamSchema } from "../../zod/expense/analysis-expense-param-schema"
import { reportPeriodRange } from "../../functions/report-year-range"
import { AdsExpenseRow } from "../../functions/report-ads"



export class PrismaExpenseRepository implements ExpenseRepositoryInterface {

    constructor (private readonly prisma: PrismaClient, private readonly actor = "system"){}
  
    async create (params: CreateExpenseRequestParams): Promise<Expense | null> {
      const {paymentDate, ...rest} = params;
      return await this.prisma.expense.create({
        data:{
          ...(paymentDate && {
            paymentDate
          }),
          ...rest,
        },
      })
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
        return tx.expense.update({where:{id:reference.expenseId},data:{...rest,...(paymentDate?{paymentDate}:{})}})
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
        return tx.expense.delete({where:{id:reference}})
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
              recurring: false, // Esporadica so com paymentDate no periodo; sem data fica de fora
              paymentDate: reportPeriodRange(Number(year), month),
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
  }