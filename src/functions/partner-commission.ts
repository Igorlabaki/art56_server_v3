export const PARTNER_MONEY_MAX_CENTS = 10_000_000_000n;

export class PartnerMoneyError extends Error {
    constructor(readonly code: "INVALID" | "SCALE" | "OVERFLOW") {
        super(code);
    }
}

export function assertRateBps(rateBps: number): void {
    if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000) {
        throw new PartnerMoneyError("INVALID");
    }
}

export function assertPersistableCents(cents: bigint): void {
    if (typeof cents !== "bigint" || cents < 0n || cents > PARTNER_MONEY_MAX_CENTS) {
        throw new PartnerMoneyError("OVERFLOW");
    }
}

export function brlDecimalToCents(raw: string): bigint {
    const text = raw.normalize("NFC").trim();
    if (!text || text.includes("-") || /[eE+]/.test(text)) throw new PartnerMoneyError("INVALID");
    if (text.includes(",") && text.includes(".")) throw new PartnerMoneyError("INVALID");
    const normalized = text.includes(",") ? text.replace(",", ".") : text;
    if (!/^\d{1,15}(\.\d{1,8})?$/.test(normalized)) throw new PartnerMoneyError("SCALE");
    const [ints, frac = ""] = normalized.split(".");
    const head = (frac + "00").slice(0, 2);
    const rest = frac.slice(2);
    let cents = BigInt(ints) * 100n + BigInt(head);
    if (rest.length > 0 && rest[0] >= "5") cents += 1n;
    assertPersistableCents(cents);
    return cents;
}

export function centsToBrlDecimal(cents: bigint): string {
    assertPersistableCents(cents);
    const whole = cents / 100n;
    const frac = (cents % 100n).toString().padStart(2, "0");
    return `${whole.toString()}.${frac}`;
}

export function centsToApiString(cents: bigint): string {
    assertPersistableCents(cents);
    return cents.toString();
}

export function percentToBps(raw: string): number {
    const text = raw.normalize("NFC").trim().replace("%", "");
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) throw new PartnerMoneyError("SCALE");
    const [whole, frac = ""] = text.split(".");
    const bps = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
    assertRateBps(bps);
    return bps;
}

export function commissionCents(basisCents: bigint, rateBps: number): bigint {
    assertPersistableCents(basisCents);
    assertRateBps(rateBps);
    return (basisCents * BigInt(rateBps) + 5000n) / 10000n;
}

export function sumCommissionCents(lines: { basisCents: bigint; rateBps: number }[]): bigint {
    return lines.reduce((sum, line) => sum + commissionCents(line.basisCents, line.rateBps), 0n);
}

export function commissionBasisCents(input: {
    location: string;
    extraHour: string;
    discountPercent: string;
    services?: string;
    barter?: boolean;
}): bigint {
    if (input.barter) return 0n;
    const base = brlDecimalToCents(input.location) + brlDecimalToCents(input.extraHour);
    assertPersistableCents(base);
    const discount = commissionCents(base, percentToBps(input.discountPercent));
    return base - discount;
}

export type PartnerMovementLine = { kind: "PAY" | "REVERSE"; amountCents: bigint };

export type PartnerObligation = {
    status: "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW";
    dueCents: bigint;
    ended: boolean;
    reason?: string;
    movements: PartnerMovementLine[];
};

export type ObligationView = {
    generated: bigint;
    voided: bigint;
    netPaid: bigint;
    pending: bigint;
    review: { contested: bigint; alreadyPaid: bigint; reason: string } | null;
};

function netPaidOf(movements: PartnerMovementLine[]): bigint {
    return movements.reduce((sum, line) => {
        assertPersistableCents(line.amountCents);
        return sum + (line.kind === "PAY" ? line.amountCents : -line.amountCents);
    }, 0n);
}

export function deriveObligation(row: PartnerObligation): ObligationView {
    assertPersistableCents(row.dueCents);
    const netPaid = netPaidOf(row.movements);
    const vigenteDue = !row.ended && row.status === "DUE";
    const remain = row.dueCents - netPaid;
    return {
        generated: row.dueCents,
        voided: row.status === "VOID" ? row.dueCents : 0n,
        netPaid,
        pending: vigenteDue && remain > 0n ? remain : 0n,
        review: row.status === "REVIEW"
            ? { contested: row.dueCents, alreadyPaid: netPaid > 0n ? netPaid : 0n, reason: row.reason ?? "" }
            : null,
    };
}

export function derivePartnerLedger(rows: PartnerObligation[]) {
    return rows.reduce(
        (ledger, row) => {
            const view = deriveObligation(row);
            const vigente = !row.ended && row.status !== "VOID";
            ledger.generatedGross += view.generated;
            ledger.voided += view.voided;
            ledger.netPaid += view.netPaid;
            ledger.pending += view.pending;
            if (vigente && row.status !== "REVIEW") ledger.generatedValid += view.generated;
            if (view.review) {
                ledger.inReview.contested += view.review.contested;
                ledger.inReview.alreadyPaid += view.review.alreadyPaid;
            }
            return ledger;
        },
        {
            generatedGross: 0n,
            voided: 0n,
            generatedValid: 0n,
            netPaid: 0n,
            pending: 0n,
            inReview: { contested: 0n, alreadyPaid: 0n },
        },
    );
}
