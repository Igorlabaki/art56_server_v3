import { addReportMoney, reportBRL, reportTicket as ticket } from "./indicator-values";
import { ExpenseType } from "@prisma/client";
import { recurringAmounts } from "./expense-recurrence";
import {
  resolveSimulatorPeriod,
  simulatorMonthSlots,
  SimulatorPeriod,
  SimulatorPeriodInput,
} from "./report-simulator-period";

export type SimulatorWarning = "INCOMPLETE_PERIOD" | "NO_HISTORY" | "NO_EXPENSES" | "PRICES_OMITTED";

export interface SimulatorProposalRow {
  startDate: Date;
  approved: boolean | null;
  totalAmount: number;
  basePrice: number;
}

export interface SimulatorExpenseRow {
  type: ExpenseType;
  amount: number;
  recurring: boolean;
  paymentDate: Date | null;
}

export interface SimulatorHistory {
  proposals: number;
  closed: number;
  conversion: number | null;
  closedTicket: number | null;
  quoteTicket: number | null;
  contractedRevenue: number;
  rentalTicket: number | null;
  monthlyProposals: number[];
  monthlyClosed: number[];
  monthlyRevenue: number[];
}

export interface SimulatorExpenses {
  total: number;
  recurring: number;
  sporadic: number;
}

export interface SimulatorBaseline {
  period: SimulatorPeriod;
  history: SimulatorHistory;
  expenses: SimulatorExpenses;
  capacity: { maxGuest: number } | null;
  eventCapacity: null;
  warnings: SimulatorWarning[];
}

export interface SimulatorBaselineInput extends SimulatorPeriodInput {
  proposals: SimulatorProposalRow[];
  expenses: SimulatorExpenseRow[];
  maxGuest?: number | null;
}

function rate(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return part / whole;
}


function inRange(date: Date, period: SimulatorPeriod): boolean {
  return date >= period.gte && date < period.lt;
}

function monthIndex(date: Date, slots: { year: number; month: number }[]): number {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  return slots.findIndex((slot) => slot.year === year && slot.month === month);
}

function capacityOf(maxGuest?: number | null): { maxGuest: number } | null {
  if (typeof maxGuest === "number" && Number.isInteger(maxGuest) && maxGuest > 0) {
    return { maxGuest };
  }
  return null;
}

export function buildSimulatorBaseline(input: SimulatorBaselineInput): SimulatorBaseline {
  const period = resolveSimulatorPeriod(input);
  const slots = simulatorMonthSlots(period);
  const monthlyProposals = slots.map(() => 0);
  const monthlyClosed = slots.map(() => 0);
  const monthlyRevenue = slots.map(() => 0);

  let proposals = 0;
  let quoteSum = 0;
  let closed = 0;
  let closedSum = 0;
  let rentalSum = 0;

  for (const row of input.proposals) {
    if (!inRange(row.startDate, period)) continue;
    proposals += 1;
    quoteSum = addReportMoney(quoteSum, row.totalAmount);
    const index = monthIndex(row.startDate, slots);
    if (index >= 0) monthlyProposals[index] += 1;
    if (row.approved) {
      closed += 1;
      closedSum = addReportMoney(closedSum, row.totalAmount);
      rentalSum = addReportMoney(rentalSum, row.basePrice);
      if (index >= 0) {
        monthlyClosed[index] += 1;
        monthlyRevenue[index] = addReportMoney(monthlyRevenue[index], row.totalAmount);
      }
    }
  }

  let recurring = 0;
  let sporadic = 0;
  for (const expense of input.expenses) {
    if (expense.recurring) {
      recurring += recurringAmounts(expense.type, expense.amount).monthly * period.months;
      continue;
    }
    if (expense.paymentDate && inRange(expense.paymentDate, period)) {
      sporadic += expense.amount;
    }
  }

  const expenses = {
    recurring,
    sporadic,
    total: recurring + sporadic,
  };

  const warnings: SimulatorWarning[] = [];
  if (period.incomplete) warnings.push("INCOMPLETE_PERIOD");
  if (proposals === 0) warnings.push("NO_HISTORY");
  if (expenses.total === 0) warnings.push("NO_EXPENSES");

  return {
    period,
    history: {
      proposals,
      closed,
      conversion: rate(closed, proposals),
      closedTicket: ticket(closedSum, closed),
      quoteTicket: ticket(quoteSum, proposals),
      contractedRevenue: reportBRL(closedSum),
      rentalTicket: ticket(rentalSum, closed),
      monthlyProposals,
      monthlyClosed,
      monthlyRevenue: monthlyRevenue.map(reportBRL),
    },
    expenses,
    capacity: capacityOf(input.maxGuest),
    eventCapacity: null,
    warnings,
  };
}
