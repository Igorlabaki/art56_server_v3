import { z } from "zod";
import { ADS_CHANNELS } from "../../functions/expense-recurrence";
import { check } from "./access";

const id = z.string().trim().min(1).max(191);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(s + "T00:00:00Z");
    return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
  }, "Data inválida");
export const fields = z
  .object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(5000).nullish(),
    category: z
      .enum([
        "Manutenção",
        "Limpeza e organização",
        "Compras",
        "Melhorias",
        "Documentação",
        "Administrativo",
        "Outros",
      ])
      .nullish(),
    priority: z.number().int().min(1).max(3).optional(),
    assigneeId: id.nullish(),
    eventId: id.nullish(),
    due: date.nullish(),
    estimate: z.number().int().min(0).max(2147483647).nullish(),
  })
  .strict();
const expense = z
  .object({
    name: z.string().trim().min(1).max(191),
    description: z.string().max(191).optional(),
    cents: z.number().int().positive().max(2147483647),
    paymentDate: date,
    category: z.enum(["MAINTENANCE", "TAX", "INVESTMENT", "ADVERTISING"]),
    trafficSource: z.enum(ADS_CHANNELS).nullish(),
  })
  .strict();
export const command = z
  .object({
    operation: z.string().uuid(),
    version: z.number().int().nonnegative(),
    action: z.enum([
      "edit",
      "start",
      "pause",
      "complete",
      "expenses",
      "review",
      "unlink",
      "archive",
      "restore",
      "reopen",
      "file",
      "removeFile",
    ]),
    fields: fields.partial().optional(),
    answer: z.enum(["NONE", "LINKED", "REVIEW"]).optional(),
    expenseIds: z.array(id).max(20).default([]),
    expenses: z.array(expense).max(20).default([]),
    expenseId: id.optional(),
    fileId: id.optional(),
  })
  .strict();
export function outcome(answer: string | undefined, count: number) {
  check(
    answer === "REVIEW" || answer === (count ? "LINKED" : "NONE"),
    "Confira a resposta e as despesas vinculadas.",
    409,
  );
  return answer!;
}
export function afterRemoval(
  done: boolean,
  previous: string,
  remaining: number,
) {
  return !remaining
    ? done || previous === "REVIEW"
      ? "REVIEW"
      : "UNKNOWN"
    : previous;
}
export function localDay(now = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
  }).format(now);
}
export function fileType(bytes: Buffer) {
  if (bytes.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a")
    return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP"
  )
    return "image/webp";
  throw new Error("Formato inválido");
}
