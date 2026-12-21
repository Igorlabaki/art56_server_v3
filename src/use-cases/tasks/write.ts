import { createHash } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { parseDateOnlyWallClock } from "../../functions/wall-clock-datetime";
import { CreateExpenseUseCase } from "../expense/create-expense/use-case-create-expense";
import { access, Access, check } from "./access";
import { command, fields, fileType, outcome } from "./rules";
import { detach, lockExpense } from "./links";
import { appendVenueAudit } from "../venue-audit/store";

type Tx = Prisma.TransactionClient;
async function taskResult(db: Tx, taskId: string, fileId: string | null, money: boolean) {
  if (!fileId) return { id: taskId };
  const visible = await db.taskFile.findFirst({
    where: { id: fileId, taskId, ...(!money ? { receiptExpenseId: null } : {}) },
    select: { id: true },
  });
  return { id: taskId, ...(visible ? { fileId: visible.id } : {}) };
}
async function validateFields(
  tx: Tx,
  a: Access,
  data: Partial<z.infer<typeof fields>>,
) {
  if (data.estimate !== undefined) check(a.money);
  if (data.eventId !== undefined) check(a.events);
  if (data.eventId)
    check(
      await tx.dateEvent.findFirst({
        where: { id: data.eventId, venueId: a.venueId },
      }),
    );
  if (data.assigneeId)
    check(
      await tx.userVenuePermission.findFirst({
        where: {
          venueId: a.venueId,
          userOrganization: {
            organizationId: a.organizationId,
            userId: data.assigneeId,
          },
        },
      }),
    );
}
const labels = {
  edit: "Detalhes atualizados",
  start: "Iniciada",
  pause: "Voltou a pendente",
  complete: "Concluída",
  expenses: "Despesa vinculada",
  review: "Gasto revisado",
  unlink: "Despesa desvinculada",
  archive: "Arquivada",
  restore: "Restaurada",
  reopen: "Reaberta",
  file: "Anexo adicionado",
  removeFile: "Anexo removido",
};
export async function write(
  db: PrismaClient,
  venueId: string,
  actor: string,
  taskId: string | null,
  input: unknown,
  file?: Express.Multer.File,
) {
  const digest = createHash("sha256")
    .update(JSON.stringify([actor, taskId, input, file?.originalname]))
    .update(file?.buffer ?? "")
    .digest("hex");
  const { operation } = z.object({ operation: z.string().uuid() }).parse(input);
  const unique = { venueId_operation: { venueId, operation } };
  return db.$transaction(
    async (tx) => {
      const a = await access(tx, venueId, actor);
      check(a.edit);
      const replay = async () => {
        const previous = await tx.taskChange.findUnique({ where: unique });
        if (previous)
          check(previous.digest === digest, "Operação já utilizada.", 409);
        return previous && taskResult(tx, previous.taskId, previous.fileId, a.money);
      };
      const previous = await replay();
      if (previous) return previous;
      const audit = { venueId, actor, operation, digest };
      if (!taskId) {
        const data = z
          .object({ operation: z.string(), fields })
          .strict()
          .parse(input).fields;
        await validateFields(tx, a, data);
        const task = await tx.venueTask.create({
          data: { ...data, venueId, createdBy: actor },
        });
        await tx.taskChange.create({
          data: { ...audit, taskId: task.id, label: "Criada" },
        });
        await appendVenueAudit(tx, {
          venueId, actorId: actor, category: "TASKS", origin: "PANEL",
          action: "TASK_CREATED", resourceType: "TASK", resourceId: task.id,
          changes: [{ field: "taskStatus", before: null, after: task.status }],
        });
        return { id: task.id };
      }
      const c = command.parse(input);
      const where = { id: taskId, venueId };
      const locked = await tx.venueTask.updateMany({
        where: { ...where, version: c.version },
        data: { version: { increment: 1 } },
      });
      if (!locked.count) {
        const retry = await replay();
        check(retry, "A tarefa mudou. Feche e abra novamente para revisar os dados antes de salvar.", 409);
        return retry;
      }
      const t = await tx.venueTask.findUniqueOrThrow({ where });
      check(
        t.archived === (c.action === "restore"),
        "Confira se a tarefa está arquivada.",
        409,
      );
      const done = t.status === "DONE";
      const links = { taskId, venueId };
      const count = await tx.taskExpense.count({ where: links });
      const data: Prisma.VenueTaskUncheckedUpdateInput = {};
      let label = labels[c.action];
      let fileId: string | null = null;
      switch (c.action) {
        case "edit": {
          check(c.fields, "Informe os campos.", 400);
          await validateFields(tx, a, c.fields);
          Object.assign(data, c.fields);
          const names: Record<string, string> = {
            title: "título",
            description: "descrição",
            priority: "prioridade",
            category: "categoria",
            due: "prazo",
            assigneeId: "responsável",
            eventId: "evento",
            estimate: "estimativa",
          };
          const changed = Object.keys(c.fields).filter(
            (k) =>
              c.fields![k as keyof typeof c.fields] !== t[k as keyof typeof t],
          );
          if (changed.length)
            label += " (" + changed.map((k) => names[k]).join(", ") + ")";
          break;
        }
        case "archive":
        case "restore":
          data.archived = c.action === "archive";
          break;
        case "start":
        case "pause":
          check(!done, "Reabra a tarefa primeiro.", 409);
          data.status = c.action === "start" ? "IN_PROGRESS" : "PENDING";
          break;
        case "reopen":
          check(done, "Tarefa já aberta.", 409);
          Object.assign(data, {
            status: "PENDING",
            completedAt: null,
            completedBy: null,
            cost: t.cost === "REVIEW" ? "REVIEW" : count ? "LINKED" : "UNKNOWN",
          });
          break;
        case "unlink":
          check(a.spend && c.expenseId);
          await detach(tx, c.expenseId, actor, taskId);
          break;
        case "file": {
          check(
            file && file.size <= 3000000,
            "Envie um arquivo de até 3 MB.",
            400,
          );
          let mime: string;
          try {
            mime = fileType(file.buffer);
          } catch {
            throw new Error("INVALID_FILE");
          }
          check(mime === file.mimetype, "Formato incompatível.", 400);
          if (c.expenseId)
            check(
              a.spend &&
                (await tx.taskExpense.findFirst({
                  where: { ...links, expenseId: c.expenseId },
                })),
            );
          const savedFile = await tx.taskFile.create({
            data: {
              taskId,
              name: file.originalname.slice(0, 180),
              mime,
              bytes: file.buffer,
              receiptExpenseId: c.expenseId,
            },
            select: { id: true },
          });
          fileId = savedFile.id;
          break;
        }
        case "removeFile": {
          check(c.fileId);
          const removed = await tx.taskFile.deleteMany({
            where: {
              id: c.fileId,
              taskId,
              ...(!a.spend ? { receiptExpenseId: null } : {}),
            },
          });
          check(removed.count);
          break;
        }
        case "complete":
        case "review":
        case "expenses": {
          if (c.action === "complete")
            check(!done, "Tarefa já concluída.", 409);
          if (c.action === "review")
            check(done, "Conclua a tarefa primeiro.", 409);
          const ids = [...c.expenseIds];
          if (ids.length || c.expenses.length || c.action === "expenses")
            check(a.spend);
          const create = new CreateExpenseUseCase({
            getByName: (where) => tx.expense.findFirst({ where }),
            create: (data) => tx.expense.create({ data }),
          });
          for (const { cents, paymentDate, ...item } of c.expenses) {
            const result = await create.execute({
              ...item,
              venueId,
              amount: cents / 100,
              paymentDate: parseDateOnlyWallClock(paymentDate).toISOString(),
              type: "SPORADIC",
              recurring: false,
            });
            ids.push(result.data.id);
          }
          for (const expenseId of ids.sort()) {
            await lockExpense(tx, expenseId);
            const eligible = await tx.expense.findFirst({
              where: {
                id: expenseId,
                venueId,
                recurring: false,
                paymentDate: { not: null },
                taskLink: null,
              },
            });
            check(eligible, "Despesa indisponível ou já vinculada.", 409);
            await tx.taskExpense.create({
              data: { ...links, expenseId, actor },
            });
          }
          if (c.action === "expenses")
            check(ids.length, "Escolha uma despesa.", 400);
          data.cost = outcome(
            c.action === "expenses" ? "LINKED" : c.answer,
            count + ids.length,
          );
          if (c.action === "complete")
            Object.assign(data, {
              status: "DONE",
              completedAt: new Date(),
              completedBy: actor,
            });
          label +=
            " · " +
            (data.cost === "NONE"
              ? "sem despesa"
              : data.cost === "REVIEW"
                ? "revisar gasto"
                : "com despesa");
          break;
        }
      }
      const saved = Object.keys(data).length ? await tx.venueTask.update({ where, data }) : t;
      await tx.taskChange.create({ data: { ...audit, taskId, label, fileId } });
      const changes = [
        { field: "taskStatus", before: t.status, after: saved.status },
        { field: "priority", before: t.priority, after: saved.priority },
        { field: "assigneeId", before: t.assigneeId, after: saved.assigneeId },
        { field: "archived", before: t.archived, after: saved.archived },
        { field: "due", before: t.due, after: saved.due },
      ].filter(({ before, after }) => before !== after);
      if (changes.length || c.action !== "edit" || label !== labels.edit) {
        await appendVenueAudit(tx, {
          venueId, actorId: actor, category: "TASKS", origin: "PANEL",
          action: "TASK_UPDATED", resourceType: "TASK", resourceId: taskId,
          changes: [{ field: "operation", before: null, after: labels[c.action] }, ...changes],
        });
      }
      return { id: taskId, ...(fileId ? { fileId } : {}) };
    },
    { isolationLevel: "ReadCommitted", timeout: 15000 },
  ).catch(async (error: unknown) => {
    // Concurrent creates can reach the unique operation key together.
    // The losing transaction has rolled back, including its task and expenses.
    if ((error as {code?: string}).code === "P2002") {
      const previous = await db.taskChange.findUnique({where: unique});
      if (previous?.digest === digest) {
        const a = await access(db, venueId, actor);
        check(a.edit);
        return taskResult(db, previous.taskId, previous.fileId, a.money);
      }
    }
    throw error;
  });
}
