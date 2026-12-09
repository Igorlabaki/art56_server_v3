import db from "../../../services/prisma-client"
import { Request, Response } from 'express';
import { handleErrors } from '../../../errors/error-handler';
import { ListExpensesUseCase } from './use-case-list-expense';
import { listExpenseRequestQuerySchema, ListExpenseRequestQuerySchema } from '../../../zod/expense/list-expense-query-schema';

class ListExpenseController {
  constructor(private listExpensesUseCase: ListExpensesUseCase) { }

  async handle(req: Request, resp: Response) {
    try {
      const query: ListExpenseRequestQuerySchema = listExpenseRequestQuerySchema
        .parse(req.query);

      // Esperar a execução do caso de uso
      const response = await this.listExpensesUseCase.execute(query);
      // Retornar o token
      const links=await db.taskExpense.findMany({where:{venueId:query.venueId,task:{venueId:query.venueId}},select:{expenseId:true,task:{select:{id:true,title:true}}}})
      const byExpense=new Map(links.map(l=>[l.expenseId,l.task]))
      return resp.status(200).json({...response,data:{expenseList:response.data.expenseList?.map(e=>({
        ...e,linkedToTask:byExpense.has(e.id),task:resp.locals.access.view?byExpense.get(e.id):undefined
      }))}});

    } catch (error) {
      // Chamar o handleErrors para formatar o erro
      const errorResponse = handleErrors(error);

      // Retornar a resposta formatada
      return resp.status(errorResponse.statusCode).json(errorResponse.body);
    }
  }
}

export { ListExpenseController };
