import { Router, Request, Response } from "express";
import multer from "multer";
import { z } from "zod";
import db from "../services/prisma-client";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { handleErrors } from "../errors/error-handler";
import { access, Access, check, TaskError } from "../use-cases/tasks/access";
import { localDay } from "../use-cases/tasks/rules";
import { write } from "../use-cases/tasks/write";

export const taskRoutes = Router({ mergeParams: true });
taskRoutes.use(ensureAuthenticate, (_, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
function route(
  fn: (req: Request, res: Response, a: Access) => Promise<unknown>,
) {
  return async (req: Request, res: Response) => {
    try {
      const a = await access(
        db,
        req.params.venueId,
        (req as AuthenticatedRequest).user.id,
      );
      check(a.view);
      const result = await fn(req, res, a);
      if (!res.headersSent) res.json(result);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (e instanceof TaskError)
        res.status(e.status).json({ message: e.message });
      else if (code === "P2002" || code === "P2034")
        res
          .status(409)
          .json({
            message:
              "Registro alterado ou já vinculado. Atualize e tente novamente.",
          });
      else if (e instanceof Error && e.message === "INVALID_FILE")
        res.status(400).json({ message: "Use PDF, PNG, JPEG ou WebP." });
      else {
        const error = handleErrors(e);
        res
          .status(error.statusCode)
          .json(
            error.statusCode >= 500
              ? { message: "Não foi possível processar a tarefa." }
              : error.body,
          );
      }
    }
  };
}
const expenseSelect = {
  id: true,
  name: true,
  category: true,
  amount: true,
  paymentDate: true,
} as const;
taskRoutes.get(
  "/summary",
  route(async (_, res, { venueId }) => {
    const today = localDay();
    const until = new Date(Date.parse(today) + 7 * 86400000).toISOString().slice(0, 10);
    const where = { venueId, archived: false, status: { not: "DONE" } };
    const [open, overdue, due] = await Promise.all([
      db.venueTask.count({ where }),
      db.venueTask.count({ where: { ...where, due: { lt: today } } }),
      db.venueTask.findMany({
        where: { ...where, due: { lte: until } },
        select: { id: true, title: true, due: true },
        orderBy: [{ due: "asc" }, { priority: "desc" }, { createdAt: "desc" }],
        take: 5,
      }),
    ]);
    return { open, overdue, due };
  }),
);
taskRoutes.get(
  "/eligible-expenses",
  route(async (req, res, a) => {
    check(a.edit && a.spend);
    const { q, page } = z
      .object({
        q: z.string().max(191).default(""),
        page: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .parse(req.query);
    return db.expense.findMany({
      where: {
        venueId: a.venueId,
        recurring: false,
        paymentDate: { not: null },
        taskLink: null,
        name: { contains: q },
      },
      select: expenseSelect,
      orderBy: [{ paymentDate: "desc" }, { id: "asc" }],
      skip: page * 20,
      take: 21,
    });
  }),
);
taskRoutes.get(
  "/",
  route(async (_, res, a) => {
    const { venueId, organizationId } = a;
    const [rows, members, events] = await Promise.all([
      db.venueTask.findMany({
        where: { venueId },
        include: {
          _count: { select: { links: true } },
          links: {
            where: {
              venueId,
              expense: { venueId },
              ...(!a.money ? { expenseId: { in: [] } } : {}),
            },
            select: { expense: { select: expenseSelect } },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      db.userVenuePermission.findMany({
        where: { venueId, userOrganization: { organizationId } },
        select: {
          userOrganization: {
            select: { user: { select: { id: true, username: true } } },
          },
        },
      }),
      a.events
        ? db.dateEvent.findMany({
            where: { venueId },
            select: { id: true, title: true, startDate: true, proposalId: true },
            orderBy: { startDate: "desc" },
          })
        : [],
    ]);
    const tasks = rows.map(
      ({ links, _count, estimate, eventId, completedAt, ...t }) => ({
        ...t,
        completedAt,
        completedDay: completedAt ? localDay(completedAt) : null,
        hasExpenses: _count.links > 0,
        eventId: a.events ? eventId : undefined,
        estimate: a.money ? estimate : undefined,
        expenses: a.money ? links.map((x) => x.expense) : undefined,
      }),
    );
    return {
      tasks,
      members: members.map((m) => m.userOrganization.user),
      events,
      access: a,
      today: localDay(),
    };
  }),
);
taskRoutes.get(
  "/:id",
  route(async (req, res, a) => {
    const task = await db.venueTask.findFirst({
      where: { venueId: a.venueId, id: req.params.id },
      select: {
        history: {
          orderBy: { createdAt: "desc" },
          select: { id: true, label: true, actor: true, createdAt: true },
        },
        files: {
          where: a.money ? {} : { receiptExpenseId: null },
          select: { id: true, name: true, receiptExpenseId: true },
        },
      },
    });
    check(task, "Tarefa indisponível.", 404);
    return task;
  }),
);
taskRoutes.get(
  "/:id/files/:file",
  route(async (req, res, a) => {
    const file = await db.taskFile.findFirst({
      where: {
        id: req.params.file,
        taskId: req.params.id,
        task: { venueId: a.venueId },
        ...(!a.money ? { receiptExpenseId: null } : {}),
      },
    });
    check(file, "Arquivo indisponível.", 404);
    res
      .set({
        "Content-Type": file.mime,
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment",
      })
      .send(file.bytes);
  }),
);
taskRoutes.post(
  "/",
  route((req, res, a) => write(db, a.venueId, a.actor, null, req.body)),
);
taskRoutes.post(
  "/:id/actions",
  route((req, res, a) =>
    write(db, a.venueId, a.actor, req.params.id, req.body),
  ),
);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 3000000, fields: 1, fieldSize: 2048 },
}).single("file");
taskRoutes.post(
  "/:id/files",
  route(async (req, res, a) => {
    check(a.edit);
    await new Promise<void>((resolve, reject) =>
      upload(req, res, (error) =>
        error
          ? reject(new TaskError("Envie um arquivo de até 3 MB."))
          : resolve(),
      ),
    );
    let body;
    try {
      body = JSON.parse(req.body.command);
    } catch {
      throw new TaskError("Envio inválido.");
    }
    check(body?.action === "file", "Envio inválido.", 400);
    return write(db, a.venueId, a.actor, req.params.id, body, req.file);
  }),
);
