import { Prisma } from "@prisma/client";
import { afterRemoval } from "./rules";
import { check } from "./access";

// Serialize linking with edits and deletion of the same existing Expense.
export async function lockExpense(tx: Prisma.TransactionClient, id: string) {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM expense WHERE id = ${id} FOR UPDATE`;
  check(rows.length, "Despesa indisponível.", 409);
}
export async function detach(
  tx: Prisma.TransactionClient,
  expenseId: string,
  actor: string,
  expectedTask?: string,
) {
  const link = await tx.taskExpense.findUnique({ where: { expenseId } });
  if (!link && !expectedTask) return;
  check(
    link && (!expectedTask || expectedTask === link.taskId),
    "Vínculo indisponível.",
    409,
  );
  const task = await tx.venueTask.update({
    where: { id: link.taskId, venueId: link.venueId },
    data: { version: { increment: 1 } },
  });
  await tx.taskExpense.delete({ where: { expenseId } });
  const remaining = await tx.taskExpense.count({ where: { taskId: task.id } });
  await tx.venueTask.update({
    where: { id: task.id },
    data: { cost: afterRemoval(task.status === "DONE", task.cost, remaining) },
  });
  if (!expectedTask)
    await tx.taskChange.create({
      data: {
        venueId: task.venueId,
        taskId: task.id,
        actor,
        label: "Despesa excluída em Despesas",
      },
    });
}
