import { OCCUPANCY_GROUPS } from "./report-occupancy";
import { reportPeriodRange } from "./report-year-range";
import { median } from "./report-lead-time";
import { civilDayNumber, REPORT_TIME_ZONE } from "./local-date";

const CLOSING_TYPES = new Set<string>(OCCUPANCY_GROUPS.events);

export interface VisitStudyVisit {
  proposalId: string | null;
  startDate: Date;
}

export interface VisitStudyProposal {
  id: string;
  approved: boolean;
}

export interface VisitStudyClosing {
  proposalId: string;
  type: string;
  createdAt: Date;
}

export interface VisitStudyComparisonRow {
  id: string;
  approved: boolean;
  hasVisit: boolean;
}

export interface VisitStudyRate {
  total: number;
  approved: number;
  rate: number | null;
}

export interface VisitStudyReport {
  year: number;
  visits: { held: number; upcoming: number; unlinked: number };
  conversion: { considered: number; approved: number; rate: number | null; closedBeforeVisit: number };
  comparison: { withVisit: VisitStudyRate; withoutVisit: VisitStudyRate };
  medianDays: number | null;
}

export interface VisitStudyInput {
  year: number;
  month?: number;
  now: Date;
  visits: VisitStudyVisit[];
  proposals: VisitStudyProposal[];
  closings: VisitStudyClosing[];
  comparison: VisitStudyComparisonRow[];
}

/** Instante real escrito como relogio de parede de Sao Paulo, em componentes UTC. */
export function wallClockNow(instant: Date, timeZone: string = REPORT_TIME_ZONE): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  }).formatToParts(instant);
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return new Date(Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"), value("second")));
}

function fraction(approved: number, total: number): number | null {
  return total === 0 ? null : approved / total;
}

function utcDay(date: Date): number {
  return civilDayNumber({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
}

function comparisonGroup(rows: VisitStudyComparisonRow[], hasVisit: boolean): VisitStudyRate {
  const selected = rows.filter((row) => row.hasVisit === hasVisit);
  const approved = selected.filter((row) => row.approved).length;
  return { total: selected.length, approved, rate: fraction(approved, selected.length) };
}

export function buildVisitStudy(input: VisitStudyInput): VisitStudyReport {
  const nowWall = wallClockNow(input.now);
  const range = reportPeriodRange(input.year, input.month);
  const approvedById = new Map(input.proposals.map((proposal) => [proposal.id, proposal.approved]));
  const visits = { held: 0, upcoming: 0, unlinked: 0 };
  const anchors = new Map<string, Date>();

  for (const visit of input.visits) {
    if (visit.startDate < range.gte || visit.startDate >= range.lt) continue;
    const proposalId = visit.proposalId?.trim() || null;
    if (!proposalId) {
      visits.unlinked += 1;
      continue;
    }
    if (visit.startDate < nowWall) {
      visits.held += 1;
      const current = anchors.get(proposalId);
      if (!current || visit.startDate < current) anchors.set(proposalId, visit.startDate);
    } else {
      visits.upcoming += 1;
    }
  }

  const earliestClosing = new Map<string, Date>();
  for (const closing of input.closings) {
    if (!CLOSING_TYPES.has(closing.type)) continue;
    const wall = wallClockNow(closing.createdAt);
    const current = earliestClosing.get(closing.proposalId);
    if (!current || wall < current) earliestClosing.set(closing.proposalId, wall);
  }

  let considered = 0;
  let approved = 0;
  let closedBeforeVisit = 0;
  const samples: number[] = [];

  for (const [proposalId, anchor] of anchors) {
    if (!approvedById.has(proposalId)) continue;
    considered += 1;
    const isApproved = approvedById.get(proposalId) === true;
    if (isApproved) approved += 1;
    const closing = earliestClosing.get(proposalId);
    if (!closing) continue;
    if (closing.getTime() <= anchor.getTime()) {
      if (isApproved) closedBeforeVisit += 1;
      continue;
    }
    samples.push(utcDay(closing) - utcDay(anchor));
  }

  return {
    year: input.year,
    visits,
    conversion: { considered, approved, rate: fraction(approved, considered), closedBeforeVisit },
    comparison: {
      withVisit: comparisonGroup(input.comparison, true),
      withoutVisit: comparisonGroup(input.comparison, false),
    },
    medianDays: median(samples),
  };
}
