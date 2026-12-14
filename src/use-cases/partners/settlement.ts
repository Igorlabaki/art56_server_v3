import { createHash, timingSafeEqual } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { localDateParts } from "../../functions/local-date";
import { minimizePartnerAudit } from "../../functions/partner-permissions";
import { recordSellerNotice } from "../sellers/seller-notice";

type Store = Prisma.TransactionClient | PrismaClient;

export type SettlementFailure = "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" | "UNPROCESSABLE" | "FORBIDDEN";

export class SettlementError extends Error {
    readonly status: number;

    constructor(
        readonly failure: SettlementFailure,
        readonly errorCode: string,
        readonly title: string,
        message: string,
    ) {
        super(message);
        this.name = title;
        this.status = failure === "BAD_REQUEST"
            ? 400
            : failure === "NOT_FOUND"
                ? 404
                : failure === "FORBIDDEN"
                    ? 403
                    : failure === "UNPROCESSABLE"
                        ? 422
                        : 409;
    }
}

export type LedgerMovement = {
    movementId: string;
    kind: "PAY" | "REVERSE";
    amount: string;
    effectiveDate: string;
    actorId: string;
    createdAt: string;
    reversesId: string | null;
    reason: string | null;
};

export type LedgerItem = {
    commissionId: string;
    version: number;
    status: string;
    amount: string;
    movements: LedgerMovement[];
};

export type LedgerSummary = {
    asOf: string;
    generated: string;
    generatedValid: string;
    void: string;
    paid: string;
    pending: string;
    review: string;
};

export type PartnerLedger = {
    summary: LedgerSummary;
    items: LedgerItem[];
    nextCursor: string | null;
};

type CommissionStatus = "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW";

type SellerScope = { sellerId: string; contactId?: never } | { contactId: string; sellerId?: never };

type LedgerFilters = SellerScope & {
    venueId: string;
    limit?: number;
    status?: CommissionStatus;
    from?: string;
    to?: string;
    cursor?: string;
    now?: Date;
};

type PaymentInput = SellerScope & {
    venueId: string;
    commissionId: string;
    actorId: string;
    idempotencyKey: string;
    expectedVersion: number;
    amount: string;
    effectiveDate: string;
    method?: string;
    note?: string;
    now?: Date;
};

type CorrectionInput = SellerScope & {
    venueId: string;
    movementId: string;
    actorId: string;
    idempotencyKey: string;
    expectedVersion: number;
    reason: string;
    effectiveDate: string;
    authorized: boolean;
    now?: Date;
};

export type PaymentResult = {
    movementId: string;
    status: "PAID";
    version: number;
};

export type CorrectionResult = {
    movementId: string;
    reversesId: string;
    status: "DUE" | "REVIEW";
    version: number;
};

type StoredMovement = {
    id: string;
    venueId: string;
    commissionId: string;
    kind: "PAY" | "REVERSE";
    amountCents: bigint;
    effectiveDate: string;
    actorId: string;
    note: string | null;
    method: string | null;
    reversesId: string | null;
    keyHash: Buffer;
    requestHash: Buffer;
    createdAt: Date;
};

const STATUSES = new Set<CommissionStatus>(["DUE", "ZERO", "PAID", "VOID", "REVIEW"]);

export async function readPartnerLedger(db: Store, input: LedgerFilters): Promise<PartnerLedger> {
    const now = input.now ?? new Date();
    const partnership = await partnershipOf(db, input.venueId, input);
    const rows = await commissionsOf(db, input.venueId, partnership.id);
    const summary = summarize(rows, now);
    const filters = {
        contactId: input.sellerId ? `seller:${partnership.id}` : input.contactId!,
        status: input.status ?? null,
        from: input.from ?? null,
        to: input.to ?? null,
    };
    const cursor = input.cursor ? decodeCursor(input.cursor, filters) : null;
    const filtered = rows
        .filter((row) => !input.status || row.status === input.status)
        .filter((row) => within(civilDate(row.closedAt), input.from, input.to))
        .sort(byRecent);
    let start = 0;
    if (cursor) {
        const index = filtered.findIndex((row) => row.id === cursor.id);
        if (index < 0) throw new SettlementError("BAD_REQUEST", "INVALID_CURSOR", "Erro na validacao", "Cursor inválido.");
        start = index + 1;
    }
    const limit = input.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new SettlementError("BAD_REQUEST", "INVALID_LIMIT", "Erro na validacao", "O limite fica entre 1 e 50.");
    }
    const page = filtered.slice(start, start + limit);
    const last = page[page.length - 1];
    const nextCursor = start + limit < filtered.length && last
        ? encodeCursor({ v: 1, id: last.id, ...filters })
        : null;
    return {
        summary,
        items: page.map(toItem),
        nextCursor,
    };
}

export async function recordPartnerPayment(db: PrismaClient, input: PaymentInput): Promise<PaymentResult> {
    const keyHash = hashKey(input.venueId, input.idempotencyKey);
    const requestHash = hashText(canonicalPayment(input));
    assertCivilDate(input.effectiveDate, input.now ?? new Date());
    assertNote(input.note);
    const existing = await findByKey(db, input.venueId, keyHash);
    if (existing) return replayPayment(db, existing, requestHash);

    try {
        return await db.$transaction(async (tx) => {
            await lockCommission(tx, input.venueId, input.commissionId);
            const raced = await findByKey(tx, input.venueId, keyHash);
            if (raced) return replayPayment(tx, raced, requestHash);
            const loaded = await loadCommission(tx, input.venueId, input, input.commissionId);
            if (loaded.status === "REVIEW") {
                throw new SettlementError("CONFLICT", "IN_REVIEW", "Conflito", "A baixa está bloqueada enquanto a obrigação estiver em revisão.");
            }
            if (loaded.status === "PAID") {
                throw new SettlementError("CONFLICT", "ALREADY_PAID", "Conflito", "A obrigação já foi baixada.");
            }
            if (loaded.status !== "DUE") {
                throw new SettlementError("CONFLICT", "NOT_PAYABLE", "Conflito", "Esta obrigação não aceita baixa.");
            }
            if (loaded.version !== input.expectedVersion) {
                throw new SettlementError("CONFLICT", "STALE_VERSION", "Conflito", "Atualize o extrato.");
            }
            if (input.amount !== loaded.dueCents.toString()) {
                throw new SettlementError("UNPROCESSABLE", "AMOUNT_MISMATCH", "Valor invalido", "Somente a baixa integral.");
            }
            const marked = await tx.partnerCommission.updateMany({
                where: { id: loaded.id, venueId: input.venueId, version: input.expectedVersion, status: "DUE" },
                data: { status: "PAID", version: { increment: 1 } },
            });
            if (marked.count !== 1) {
                const winner = await findByKey(tx, input.venueId, keyHash);
                if (winner) return replayPayment(tx, winner, requestHash);
                throw new SettlementError("CONFLICT", "ALREADY_PAID", "Conflito", "A obrigação já foi baixada.");
            }
            const version = input.expectedVersion + 1;
            const movement = await tx.partnerMovement.create({
                data: {
                    venueId: input.venueId,
                    commissionId: loaded.id,
                    kind: "PAY",
                    amountCents: loaded.dueCents,
                    effectiveDate: input.effectiveDate,
                    actorId: input.actorId,
                    note: input.note ?? null,
                    method: input.method ?? null,
                    keyHash,
                    requestHash,
                },
                select: { id: true },
            });
            await writeAudit(tx, {
                venueId: input.venueId,
                partnershipId: loaded.partnershipId,
                commissionId: loaded.id,
                action: "commission.paid",
                actorId: input.actorId,
                reason: input.note ?? null,
                requestId: movement.id,
                after: { movementId: movement.id, status: "PAID", version },
            });
            await recordSellerNotice(tx, {
                partnershipId: loaded.partnershipId,
                venueId: input.venueId,
                kind: "COMMISSION_PAID",
                sourceKey: `payment:${movement.id}`,
            });
            return { movementId: movement.id, status: "PAID" as const, version };
        });
    } catch (error) {
        return recoverPayment(db, error, input.venueId, keyHash, requestHash);
    }
}

export async function recordPartnerCorrection(db: PrismaClient, input: CorrectionInput): Promise<CorrectionResult> {
    if (!input.authorized) {
        throw new SettlementError("FORBIDDEN", "CORRECTION_FORBIDDEN", "Acesso negado", "A correção exige autorização.");
    }
    const reason = input.reason.trim();
    if (!reason) {
        throw new SettlementError("UNPROCESSABLE", "REASON_REQUIRED", "Motivo ausente", "A correção exige um motivo.");
    }
    if (reason.length > 280) {
        throw new SettlementError("UNPROCESSABLE", "REASON_REQUIRED", "Motivo ausente", "A correção exige um motivo.");
    }
    assertCivilDate(input.effectiveDate, input.now ?? new Date());
    const keyHash = hashKey(input.venueId, input.idempotencyKey);
    const requestHash = hashText(canonicalCorrection(input, reason));
    const existing = await findByKey(db, input.venueId, keyHash);
    if (existing) return replayCorrection(db, existing, requestHash);

    try {
        return await db.$transaction(async (tx) => {
            const raced = await findByKey(tx, input.venueId, keyHash);
            if (raced) return replayCorrection(tx, raced, requestHash);
            const payment = await tx.partnerMovement.findFirst({
                where: { id: input.movementId, venueId: input.venueId, kind: "PAY" },
            });
            if (!payment) throw new SettlementError("NOT_FOUND", "MOVEMENT_NOT_FOUND", "Nao encontrado", "Lançamento não encontrado.");
            await lockCommission(tx, input.venueId, payment.commissionId);
            const loaded = await loadCommission(tx, input.venueId, input, payment.commissionId);
            const prior = await tx.partnerMovement.findFirst({ where: { reversesId: payment.id } });
            if (prior) {
                if (sameBytes(prior.keyHash, keyHash)) return replayCorrection(tx, prior, requestHash);
                throw new SettlementError("CONFLICT", "ALREADY_REVERSED", "Conflito", "Esta baixa já foi corrigida.");
            }
            if (loaded.version !== input.expectedVersion) {
                throw new SettlementError("CONFLICT", "STALE_VERSION", "Conflito", "Atualize o extrato.");
            }
            const nextStatus: "DUE" | "REVIEW" = loaded.status === "PAID" && loaded.activeKey ? "DUE" : "REVIEW";
            if (loaded.status !== "PAID" && loaded.status !== "REVIEW") {
                throw new SettlementError("CONFLICT", "NOT_REVERSIBLE", "Conflito", "Este lançamento não aceita correção.");
            }
            const marked = await tx.partnerCommission.updateMany({
                where: {
                    id: loaded.id,
                    venueId: input.venueId,
                    version: input.expectedVersion,
                    status: loaded.status,
                },
                data: { status: nextStatus, version: { increment: 1 } },
            });
            if (marked.count !== 1) {
                const winner = await findByKey(tx, input.venueId, keyHash);
                if (winner) return replayCorrection(tx, winner, requestHash);
                const taken = await tx.partnerMovement.findFirst({ where: { reversesId: payment.id } });
                if (taken) throw new SettlementError("CONFLICT", "ALREADY_REVERSED", "Conflito", "Esta baixa já foi corrigida.");
                throw new SettlementError("CONFLICT", "STALE_VERSION", "Conflito", "Atualize o extrato.");
            }
            const version = input.expectedVersion + 1;
            const movement = await tx.partnerMovement.create({
                data: {
                    venueId: input.venueId,
                    commissionId: loaded.id,
                    kind: "REVERSE",
                    amountCents: payment.amountCents,
                    effectiveDate: input.effectiveDate,
                    actorId: input.actorId,
                    note: reason,
                    reversesId: payment.id,
                    keyHash,
                    requestHash,
                },
                select: { id: true },
            });
            await writeAudit(tx, {
                venueId: input.venueId,
                partnershipId: loaded.partnershipId,
                commissionId: loaded.id,
                action: "commission.reversed",
                actorId: input.actorId,
                reason,
                requestId: movement.id,
                after: { movementId: movement.id, reversesId: payment.id, status: nextStatus, version },
            });
            await recordSellerNotice(tx, {
                partnershipId: loaded.partnershipId,
                venueId: input.venueId,
                kind: nextStatus === "REVIEW" ? "COMMISSION_REVIEW" : "COMMISSION_DUE",
                sourceKey: nextStatus === "REVIEW" ? `review:${loaded.id}:${version}` : `commission:${loaded.id}:due:${version}`,
            });
            return { movementId: movement.id, reversesId: payment.id, status: nextStatus, version };
        });
    } catch (error) {
        return recoverCorrection(db, error, input.venueId, keyHash, requestHash);
    }
}

function canonicalPayment(input: PaymentInput): string {
    return ["pay", input.commissionId, ...(input.sellerId ? [input.sellerId] : []), String(input.expectedVersion), input.amount, input.effectiveDate, input.method ?? "", input.note ?? ""].join("\n");
}

function canonicalCorrection(input: CorrectionInput, reason: string): string {
    return ["reverse", input.movementId, ...(input.sellerId ? [input.sellerId] : []), String(input.expectedVersion), reason, input.effectiveDate].join("\n");
}

async function replayPayment(db: Store, movement: StoredMovement, requestHash: Buffer): Promise<PaymentResult> {
    assertSameRequest(movement, requestHash, "PAY");
    const recorded = await recordedResult(db, movement);
    return { movementId: movement.id, status: "PAID", version: recorded.version };
}

async function replayCorrection(db: Store, movement: StoredMovement, requestHash: Buffer): Promise<CorrectionResult> {
    assertSameRequest(movement, requestHash, "REVERSE");
    const recorded = await recordedResult(db, movement);
    return {
        movementId: movement.id,
        reversesId: movement.reversesId ?? "",
        status: recorded.status === "REVIEW" ? "REVIEW" : "DUE",
        version: recorded.version,
    };
}

function assertSameRequest(movement: StoredMovement, requestHash: Buffer, kind: "PAY" | "REVERSE"): void {
    if (movement.kind !== kind || !sameBytes(movement.requestHash, requestHash)) {
        throw new SettlementError("CONFLICT", "IDEMPOTENCY_CONFLICT", "Conflito", "A chave já foi usada com outro conteúdo.");
    }
}

async function recordedResult(db: Store, movement: StoredMovement): Promise<{ version: number; status: string }> {
    const audit = await db.partnerAudit.findFirst({
        where: { venueId: movement.venueId, commissionId: movement.commissionId, requestId: movement.id },
        select: { after: true },
    });
    const after = audit?.after as { version?: number; status?: string } | null;
    return { version: after?.version ?? 0, status: after?.status ?? "DUE" };
}

async function recoverPayment(
    db: PrismaClient,
    error: unknown,
    venueId: string,
    keyHash: Buffer,
    requestHash: Buffer,
): Promise<PaymentResult> {
    if (error instanceof SettlementError) throw error;
    if (!isUniqueConflict(error)) throw error;
    const existing = await findByKey(db, venueId, keyHash);
    if (!existing) throw new SettlementError("CONFLICT", "ALREADY_PAID", "Conflito", "A obrigação já foi baixada.");
    return replayPayment(db, existing, requestHash);
}

async function recoverCorrection(
    db: PrismaClient,
    error: unknown,
    venueId: string,
    keyHash: Buffer,
    requestHash: Buffer,
): Promise<CorrectionResult> {
    if (error instanceof SettlementError) throw error;
    if (!isUniqueConflict(error)) throw error;
    const existing = await findByKey(db, venueId, keyHash);
    if (existing) return replayCorrection(db, existing, requestHash);
    throw new SettlementError("CONFLICT", "ALREADY_REVERSED", "Conflito", "Esta baixa já foi corrigida.");
}

function isUniqueConflict(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

async function partnershipOf(db: Store, venueId: string, scope: SellerScope): Promise<{ id: string }> {
    const partnership = await db.partnership.findFirst({
        where: scope.sellerId ? { venueId, id: scope.sellerId } : { venueId, contactId: scope.contactId },
        select: { id: true },
    });
    if (!partnership) throw new SettlementError("NOT_FOUND", "PARTNER_NOT_FOUND", "Nao encontrado", "Parceiro não encontrado.");
    return partnership;
}

type LoadedCommission = {
    id: string;
    version: number;
    status: CommissionStatus;
    dueCents: bigint;
    activeKey: string | null;
    partnershipId: string;
    closedAt: Date;
    movements: StoredMovement[];
};

async function loadCommission(
    db: Store,
    venueId: string,
    scope: SellerScope,
    commissionId: string,
): Promise<LoadedCommission> {
    const partnership = await partnershipOf(db, venueId, scope);
    const rows = await commissionsOf(db, venueId, partnership.id);
    const loaded = rows.find((row) => row.id === commissionId);
    if (!loaded) throw new SettlementError("NOT_FOUND", "COMMISSION_NOT_FOUND", "Nao encontrado", "Obrigação não encontrada.");
    return loaded;
}

async function commissionsOf(db: Store, venueId: string, partnershipId: string): Promise<LoadedCommission[]> {
    const referrals = await db.referral.findMany({
        where: { venueId, partnershipId },
        select: { id: true, partnershipId: true },
    });
    const referralIds = referrals.map((row) => row.id);
    if (referralIds.length === 0) return [];
    const commissions = await db.partnerCommission.findMany({
        where: { venueId, referralId: { in: referralIds } },
        select: {
            id: true,
            version: true,
            status: true,
            dueCents: true,
            activeKey: true,
            closedAt: true,
            referralId: true,
            movements: true,
        },
    });
    return commissions.map((row) => ({
        id: row.id,
        version: row.version,
        status: assertStatus(row.status),
        dueCents: row.dueCents,
        activeKey: row.activeKey,
        partnershipId,
        closedAt: row.closedAt,
        movements: row.movements as StoredMovement[],
    }));
}

function assertStatus(status: string): CommissionStatus {
    if (!STATUSES.has(status as CommissionStatus)) {
        throw new SettlementError("CONFLICT", "NOT_PAYABLE", "Conflito", "Esta obrigação não aceita baixa.");
    }
    return status as CommissionStatus;
}

async function lockCommission(db: Store, venueId: string, commissionId: string): Promise<void> {
    await db.$queryRaw`SELECT id FROM partner_commission WHERE id = ${commissionId} AND venueId = ${venueId} FOR UPDATE`;
}

async function findByKey(db: Store, venueId: string, keyHash: Buffer): Promise<StoredMovement | null> {
    const row = await db.partnerMovement.findFirst({ where: { venueId, keyHash } });
    return (row as StoredMovement | null) ?? null;
}

async function writeAudit(db: Store, input: {
    venueId: string;
    partnershipId: string;
    commissionId: string;
    action: string;
    actorId: string;
    reason: string | null;
    requestId: string;
    after: Record<string, unknown>;
}): Promise<void> {
    await db.partnerAudit.create({
        data: {
            venueId: input.venueId,
            partnershipId: input.partnershipId,
            commissionId: input.commissionId,
            action: input.action,
            actorId: input.actorId,
            systemOrigin: false,
            reason: input.reason,
            requestId: input.requestId,
            after: minimizePartnerAudit(input.after) as Prisma.InputJsonValue,
        },
    });
}

function summarize(rows: LoadedCommission[], now: Date): LedgerSummary {
    let generated = 0n;
    let generatedValid = 0n;
    let voided = 0n;
    let pending = 0n;
    let review = 0n;
    let paid = 0n;
    for (const row of rows) {
        generated += row.dueCents;
        if (row.status === "VOID") voided += row.dueCents;
        if (row.status === "DUE" || row.status === "ZERO" || row.status === "PAID") generatedValid += row.dueCents;
        if (row.status === "REVIEW") review += row.dueCents;
        const net = netPaid(row.movements);
        paid += net;
        if (row.status === "DUE") {
            const remainder = row.dueCents - net;
            if (remainder > 0n) pending += remainder;
        }
    }
    return {
        asOf: now.toISOString(),
        generated: generated.toString(),
        generatedValid: generatedValid.toString(),
        void: voided.toString(),
        paid: paid.toString(),
        pending: pending.toString(),
        review: review.toString(),
    };
}

function netPaid(movements: StoredMovement[]): bigint {
    return movements.reduce((sum, line) => sum + (line.kind === "PAY" ? line.amountCents : -line.amountCents), 0n);
}

function toItem(row: LoadedCommission): LedgerItem {
    return {
        commissionId: row.id,
        version: row.version,
        status: row.status,
        amount: row.dueCents.toString(),
        movements: [...row.movements].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id)).map((line) => ({
            movementId: line.id,
            kind: line.kind,
            amount: line.amountCents.toString(),
            effectiveDate: line.effectiveDate,
            actorId: line.actorId,
            createdAt: line.createdAt.toISOString(),
            reversesId: line.reversesId,
            reason: line.kind === "REVERSE" ? line.note : null,
        })),
    };
}

function byRecent(left: LoadedCommission, right: LoadedCommission): number {
    const time = right.closedAt.getTime() - left.closedAt.getTime();
    if (time !== 0) return time;
    return right.id.localeCompare(left.id);
}

function within(day: string, from?: string, to?: string): boolean {
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
}

function civilDate(date: Date): string {
    const parts = localDateParts(date);
    return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function assertCivilDate(value: string, now: Date): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !isRealDate(value)) {
        throw new SettlementError("UNPROCESSABLE", "INVALID_DATE", "Data invalida", "Informe uma data civil válida.");
    }
    if (value > civilDate(now)) {
        throw new SettlementError("UNPROCESSABLE", "FUTURE_DATE", "Data invalida", "A data civil não pode ser futura.");
    }
}

function isRealDate(value: string): boolean {
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function assertNote(note: string | undefined): void {
    if (!note) return;
    if (note.length > 280 || /@/.test(note) || /\d{8,}/.test(note)) {
        throw new SettlementError("UNPROCESSABLE", "SENSITIVE_NOTE", "Observacao invalida", "A observação não pode trazer dados bancários ou de contato.");
    }
}

function hashKey(venueId: string, key: string): Buffer {
    if (!key.trim() || key.length > 200) {
        throw new SettlementError("BAD_REQUEST", "IDEMPOTENCY_KEY_REQUIRED", "Erro na validacao", "Informe a chave de idempotência.");
    }
    return hashText(`${venueId}\n${key.trim()}`);
}

function hashText(value: string): Buffer {
    return createHash("sha256").update(value, "utf8").digest();
}

function sameBytes(left: Buffer, right: Buffer): boolean {
    return left.length === right.length && timingSafeEqual(left, right);
}

function encodeCursor(payload: { v: 1; id: string; contactId: string; status: string | null; from: string | null; to: string | null }): string {
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: string, filters: { contactId: string; status: string | null; from: string | null; to: string | null }): { id: string } {
    let parsed: { v?: number; id?: string; contactId?: string; status?: string | null; from?: string | null; to?: string | null };
    try {
        parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as typeof parsed;
    } catch {
        throw new SettlementError("BAD_REQUEST", "INVALID_CURSOR", "Erro na validacao", "Cursor inválido.");
    }
    if (parsed.v !== 1 || !parsed.id || parsed.contactId !== filters.contactId || parsed.status !== filters.status || parsed.from !== filters.from || parsed.to !== filters.to) {
        throw new SettlementError("BAD_REQUEST", "INVALID_CURSOR", "Erro na validacao", "Cursor inválido.");
    }
    return { id: parsed.id };
}
