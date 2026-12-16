export type CommissionMovement = { kind: "PAY" | "REVERSE"; amountCents: bigint };

export function currentCommissionCycle<T extends { cycle: number; endedAt: Date | null }>(rows: T[]): T | null {
    const open = rows.find((row) => row.endedAt == null);
    if (open) return open;
    return [...rows].sort((left, right) => right.cycle - left.cycle)[0] ?? null;
}

export function netCommissionPaid(movements: CommissionMovement[]): bigint {
    return movements.reduce((sum, line) => sum + (line.kind === "PAY" ? line.amountCents : -line.amountCents), 0n);
}

export function pendingCommissionCents(status: string, dueCents: bigint, paid: bigint): bigint {
    return status === "DUE" && dueCents > paid ? dueCents - paid : 0n;
}
