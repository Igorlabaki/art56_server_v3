import { z } from "zod";

export const partnerParamsSchema = z.object({
    venueId: z.string().min(1),
    contactId: z.string().min(1),
}).strict();

export const savePartnerSchema = z.object({
    enabled: z.boolean(),
    rateBps: z.number().nullable(),
    expectedVersion: z.number().int().nonnegative(),
}).strict();

export const issuePartnerAccessSchema = z.object({
    rotate: z.boolean().optional(),
    expectedVersion: z.number().int().nonnegative(),
}).strict();

export const ledgerQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(50).optional(),
    status: z.enum(["DUE", "ZERO", "PAID", "VOID", "REVIEW"]).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    cursor: z.string().min(1).optional(),
});

export const paymentBodySchema = z.object({
    expectedVersion: z.number().int().nonnegative(),
    amount: z.string().regex(/^\d+$/),
    effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    method: z.string().max(40).optional(),
    note: z.string().max(280).optional(),
}).strict();

export const reversalBodySchema = z.object({
    expectedVersion: z.number().int().nonnegative(),
    reason: z.string().max(280),
    effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).strict();

export const paymentParamsSchema = partnerParamsSchema.extend({
    commissionId: z.string().min(1),
}).strict();

export const reversalParamsSchema = partnerParamsSchema.extend({
    movementId: z.string().min(1),
}).strict();

export function readIfMatch(header: unknown): number | null {
    const raw = Array.isArray(header) ? header[0] : header;
    if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return null;
    return Number(raw.trim());
}
