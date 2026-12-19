import db from "../services/prisma-client"
import { AuthenticatedRequest } from "../types/authenticated-request"
import { access, check, TaskError } from "../use-cases/tasks/access"
import { Router, RequestHandler } from "express"
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { listExpenseFactory } from "../use-cases/expense/list-expense/factory-list-expense";
import { createExpenseFactory } from "../use-cases/expense/create-expense/factory-create-expense";
import { deleteExpenseFactory } from "../use-cases/expense/delete-expense/factory-delete-expense";
import { updateExpenseFactory } from "../use-cases/expense/update-expense/factory-update-expense";
import { analysisExpenseFactory } from "../use-cases/expense/analysis-expense/factory-analysis-expense";
import { proposalAuditContext } from "../use-cases/venue-audit/proposal-audit";

const expenseRoutes = Router()

expenseRoutes.use(ensureAuthenticate)
expenseRoutes.use(proposalAuditContext)
const authorize = (report = false): RequestHandler => async(req,res,next)=>{
    try {
        const actor=(req as AuthenticatedRequest).user.id
        let venueId=req.method==="POST"?req.body?.venueId:req.query.venueId
        if(req.method==="PUT" || req.method==="DELETE"){
            const id=req.method==="PUT"?req.body?.expenseId:req.params.expenseId
            check(typeof id==="string")
            venueId=(await db.expense.findUnique({where:{id},select:{venueId:true}}))?.venueId
        }
        const a=await access(db,venueId,actor)
        const reading = req.method === "GET" || req.method === "HEAD"
        check(reading ? a.money || (report && a.reports) : a.spend)
        res.locals.access=a
        res.set("Cache-Control","private, no-store")
        next()
    } catch(e) {
        res.status(e instanceof TaskError?e.status:500).json({message:"Não foi possível acessar as despesas deste espaço."})
    }
}

// Register
expenseRoutes.post("/create", authorize(), async (req, res) => {
    const controller = createExpenseFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// List
expenseRoutes.get("/list/:venueId?/:name?", authorize(), async (req, res) => {
    const controller = listExpenseFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Delete
expenseRoutes.delete("/delete/:expenseId", authorize(), async (req, res) => {
    const controller = deleteExpenseFactory(res.locals.access.actor);  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Update
expenseRoutes.put("/update", authorize(), async (req, res) => {
    const controller = updateExpenseFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// Analysis
expenseRoutes.get("/analysis?:venueId?/:year?", authorize(true), async (req, res) => {
    const controller = analysisExpenseFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

export { expenseRoutes }
