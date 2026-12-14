import { PortalOrder } from "../partners/portal";

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class SellerReportDateError extends Error {
    constructor(readonly date: string) {
        super(`data fora do calendário: ${date}`);
        this.name = "SellerReportDateError";
    }
}

export type SellerReport = {
    requests: number;
    closed: number;
    generated: string;
    pending: string;
    paid: string;
};

export function sellerReport(orders: PortalOrder[], year: string, month: string): SellerReport {
    const prefix = month ? `${year}-${month}-` : `${year}-`;
    let generated = 0n;
    let pending = 0n;
    let paid = 0n;
    let requests = 0;
    let closed = 0;
    for (const order of orders) {
        if (!CALENDAR_DATE.test(order.date)) throw new SellerReportDateError(order.date);
        if (!order.date.startsWith(prefix)) continue;
        requests += 1;
        if (order.closed) closed += 1;
        generated += order.generatedCents;
        pending += order.pendingCents;
        paid += order.paidCents;
    }
    return {
        requests,
        closed,
        generated: generated.toString(),
        pending: pending.toString(),
        paid: paid.toString(),
    };
}
