import {agendaHints} from "./agenda-schemas";
import { asCents, checked, guestRange, meanCents, priceEdges, totalCents } from "../functions/indicator-values";
import { localDateParts, zonedMidnight } from "../functions/local-date";
import { allowed, Args, bounded, DB, ensure, Failure, iso, period, Session } from "./policy";
import { options } from "./analytics";

function civil(date: Date) {
  const { year, month, day } = localDateParts(date);
  return new Date(Date.UTC(year, month - 1, day));
}
function midnight(d: Date) { return zonedMidnight(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) }
function interval(range: Args["priceRange"]) {
  if (!range) return (_: number | null) => true;
  ensure((!range.minExclusive || range.min !== undefined) && (!range.maxExclusive || range.max !== undefined));
  const lo = (range.min ?? 0) + Number(!!range.minExclusive), hi = (range.max ?? Number.MAX_SAFE_INTEGER) - Number(!!range.maxExclusive);
  ensure(lo <= hi);
  return (v: number | null) => v !== null && v >= lo && v <= hi;
}
type Sale = { approved: boolean, totalAmount: number, guestNumber: number | null, trafficSource: string | null, eventCategory: string | null, date: Date };
function stats(rows: Sale[]) {
  const wins = rows.filter(r => r.approved), valid = wins.filter(r => r.guestNumber !== null && r.guestNumber > 0);
  const guests = valid.reduce((n, r) => checked(n + r.guestNumber!), 0);
  const amount = (group: Sale[]) => totalCents(group, r => r.totalAmount);
  const quotedCents = amount(rows), approvedCents = amount(wins), eligibleCents = amount(valid);
  return {
    proposals: rows.length,
    approved: wins.length,
    conversion: rows.length ? wins.length / rows.length : null,
    quotedCents,
    approvedCents,
    quoteTicketCents: meanCents(quotedCents, rows.length),
    closedTicketCents: meanCents(approvedCents, wins.length),
    guests,
    eligibleApproved: valid.length,
    eligibleCents,
    perGuestCents: meanCents(eligibleCents, guests)
  };
}
async function sales(db: DB, s: Session, a: Args, cutoff: string) {
  const creation = a.basis === "createdAt", filters = a.filters ?? [];
  const dims = filters.map(f => f.dimension);
  if (a.priceRange) dims.push("price_band");
  if (a.guestRange) dims.push("guest_band");
  ensure(dims.length <= 2 && new Set(dims).size === dims.length && (!a.secondary || a.dimension && a.secondary !== a.dimension));
  const price = interval(a.priceRange), guest = interval(a.guestRange);
  const priceMode = a.priceRange ? "range" : a.priceMode ?? (a.compare ? "fixed" : "panel");
  ensure(!a.priceRange || !a.priceMode);
  const prices = [a.dimension, a.secondary, ...dims].includes("price_band");
  ensure(!a.priceMode || prices);
  ensure(!(a.priceRange && [a.dimension, a.secondary].includes("price_band")));
  const allowedKeys = new Set([...options.filter(x => !x.startsWith("guest_band=")), ...["0-50", "51-100", "101-150", "151+", "unknown"].map(x => "guest_band=" + x), "event_category=unknown", "declared_source=unknown", ...Array.from({length:12},(_,m)=>"month="+String(m+1).padStart(2,"0"))]);
  for (const f of filters) ensure(f.dimension === "price_band" && priceMode === "panel" ? /^q[1-4]$/.test(f.key) : allowedKeys.has(f.dimension + "=" + f.key), "UNSUPPORTED");
  async function read(args: Args) {
    const { from, to, period: p } = period(args, a.basis);
    const all = bounded(await db.proposal.findMany({
      where: { venueId: s.venueId, [a.basis]: { gte: creation ? midnight(from) : from, lt: creation ? midnight(to) : to } },
      select: {
        createdAt: true,
        startDate: true,
        approved: true,
        totalAmount: true,
        guestNumber: true,
        eventCategory: true,
        trafficSource: true
      },
      take: 5000
    }), 4999);
    const base = all.map(r => ({ ...r, date: creation ? civil(r.createdAt) : r.startDate }));
    function fields(r: Sale): Record<string, string> {
      if (r.guestNumber != null) checked(r.guestNumber);
      return {
        month: iso(r.date).slice(5, 7),
        year: iso(r.date).slice(0, 4),
        weekday: String(r.date.getUTCDay() || 7),
        declared_source: r.trafficSource || "unknown",
        event_category: r.eventCategory || "unknown",
        guest_band: guestRange(r.guestNumber)
      };
    }
    const eligible = base.filter(r => guest(r.guestNumber) && price(asCents(r.totalAmount)) && filters.every(f => f.dimension === "price_band" || fields(r)[f.dimension] === f.key));
    const cutsCents = !prices || !eligible.length || priceMode === "range" ? [] : priceMode === "fixed" ? [500000, 1000000] : priceEdges((a.priceMode === "panel" ? base : eligible).map(r => asCents(r.totalAmount))).slice(1, -1);
    if (priceMode === "panel" && prices) for (const f of filters) if (f.dimension === "price_band") ensure(Number(f.key.slice(1)) <= cutsCents.length + 1, "UNSUPPORTED");
    const groups = new Map<string, Sale[]>(), rows: Sale[] = [];
    for (const r of eligible) {
      const index = cutsCents.filter(c => asCents(r.totalAmount) >= c).length;
      const keys = fields(r);
      keys.price_band = priceMode === "fixed" ? ["low", "middle", "high"][index] : "q" + (index + 1);
      if (!filters.every(f => keys[f.dimension] === f.key)) continue;
      rows.push(r);
      if (a.dimension) {
        const key = [keys[a.dimension], keys[a.secondary]].filter(Boolean).join("/");
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(r);
      }
    }
    if ([a.dimension, a.secondary].includes("month") && ![a.dimension, a.secondary].includes("year")) ensure(p.start.slice(0, 4) === p.end.slice(0, 4) || from.getUTCMonth() > new Date(p.end).getUTCMonth(), "UNSUPPORTED");
    if (a.dimension === "month" && !a.secondary && !dims.includes("month")) {
      for (let d = new Date(from); d < to; d.setUTCMonth(d.getUTCMonth() + 1)) {
        d.setUTCDate(1);
        const k = iso(d).slice(5, 7);
        if (!groups.has(k)) groups.set(k, []);
      }
    }
    const summary = stats(rows);
    function quality(field: string, test: (r: Sale) => boolean) {
      const group = stats(rows.filter(test));
      return {
        field,
        proposals: group.proposals,
        approvedCents: group.approvedCents,
        volumeShare: rows.length ? group.proposals / rows.length : null,
        valueShare: summary.approvedCents ? group.approvedCents / summary.approvedCents : null
      };
    }
    return {
      period: p,
      incomplete: p.end >= cutoff,
      priceMode,
      cutsCents,
      summary,
      coverage: [quality("source_other", r => r.trafficSource === "OTHER"), quality("source_missing", r => !r.trafficSource), quality("category_missing", r => !r.eventCategory), quality("category_other", r => r.eventCategory === "OTHER"), quality("guests_missing", r => r.guestNumber == null), quality("guests_zero", r => r.guestNumber === 0)],
      rows: bounded([...groups.keys()].sort(), 30).map(key => ({ key, stats: stats(groups.get(key)!) }))
    };
  }
  const shift = (v: string) => {
    const d = new Date(v);
    d.setUTCFullYear(d.getUTCFullYear() - 1);
    ensure(iso(d).slice(4) === v.slice(4), "UNSUPPORTED");
    return iso(d)
  };
  const current = await read(a), previous = a.compare ? await read(a.year ? { ...a, year: a.year - 1 } : { ...a, start: shift(a.start), end: shift(a.end) }) : null;
  return {
    period: current.period,
    data: { current, previous },
    limitations: [creation ? "Valor aprovado da safra criada. Não representa fechamento no período." : "Contratado por evento aprovado. Agenda não conciliada.", "Status atual. Origem declarada não prova retorno. Revisar ausências e Outros antes de redistribuir verba.", ...(prices && priceMode === "panel" && previous ? ["Quartis recalculados por período. Compare os cortes."] : [])]
  };
}

async function finance(db: DB, s: Session, a: Args, cutoff: string) {
  const flow = a.mode === "flow", venueId = s.venueId;
  const { from, to, period: p } = period(a, flow ? "paymentDate" : "startDate");
  const end = new Date(cutoff); end.setUTCDate(end.getUTCDate() + 1);
  const sales = flow ? [] : bounded(await db.proposal.findMany({
    where: { venueId, approved: true, startDate: { gte: from, lt: to } },
    select: { id: true, startDate: true, totalAmount: true, amountPaid: true },
    take: 4000
  }), 3999);
  const entries = bounded(await db.payment.findMany({
    where: flow ? { venueId, paymentDate: { gte: from, lt: end < to ? end : to } } : { proposalId: { in: sales.map(r => r.id) } },
    select: {
      proposalId: true,
      venueId: true,
      paymentDate: true,
      amount: true,
      proposal: { select: { venueId: true, startDate: true } }
    },
    take: 6000
  }), 5999);
  const balance = new Map(sales.map(r => [r.id, { full: 0, paid: 0, advance: 0 }]));
  for (const e of entries) {
    ensure(e.venueId === venueId && e.proposal?.venueId === venueId, "NO_COVERAGE");
    const value = asCents(e.amount);
    if (flow) continue;
    const b = balance.get(e.proposalId);
    ensure(b, "NO_COVERAGE");
    b.full = checked(b.full + value);
    if (e.paymentDate >= end) continue;
    b.paid = checked(b.paid + value);
    if (iso(e.paymentDate) < iso(e.proposal.startDate)) b.advance = checked(b.advance + value);
  }
  function aggregate(month?: number) {
    const matches = (d: Date) => !month || d.getUTCMonth() + 1 === month;
    if (flow) {
      const payments = entries.filter(e => e.paymentDate < end && matches(e.paymentDate));
      return {
        sample: new Set(payments.map(e => e.proposalId)).size,
        flowCents: totalCents(payments, e => e.amount),
        advanceCents: totalCents(payments.filter(e => iso(e.paymentDate) < iso(e.proposal!.startDate)), e => e.amount),
        contractedCents: null,
        appliedCents: null,
        creditCents: null,
        outstandingCents: null,
        receivedRatio: null,
        overdueCents: null
      };
    }
    let contractedCents = 0, appliedCents = 0, creditCents = 0, outstandingCents = 0, advanceCents = 0, sample = 0;
    for (const r of sales.filter(r => matches(r.startDate))) {
      const b = balance.get(r.id)!;
      ensure(r.amountPaid != null && asCents(r.amountPaid) === b.full, "NO_COVERAGE");
      const value = asCents(r.totalAmount);
      sample++;
      contractedCents = checked(contractedCents + value);
      appliedCents = checked(appliedCents + b.paid);
      creditCents = checked(creditCents + Math.max(0, b.paid - value));
      outstandingCents = checked(outstandingCents + Math.max(0, value - b.paid));
      advanceCents = checked(advanceCents + b.advance);
    }
    ensure(checked(contractedCents + creditCents) === checked(appliedCents + outstandingCents), "NO_COVERAGE");
    return {
      sample,
      flowCents: null,
      contractedCents,
      appliedCents,
      creditCents,
      outstandingCents,
      advanceCents,
      receivedRatio: contractedCents ? appliedCents / contractedCents : null,
      overdueCents: null
    };
  }
  return {
    period: p,
    data: {
      mode: a.mode,
      cutoff,
      incomplete: p.end >= cutoff,
      summary: aggregate(),
      rows: (a.month ? [a.month] : Array.from({ length: 12 }, (_, i) => i + 1)).map(month => ({ month, ...aggregate(month) }))
    },
    limitations: ["Sem vencimentos confiáveis. Antecipação antes do dia do evento. " + (flow ? "Seleção por pagamento até o corte." : "Seleção por evento aprovado. Aplicado até o corte, inclusive outros anos.")]
  };
}
export async function indicators(db: DB, s: Session, name: string, a: Args, stamp: string) {
  ensure(s.privateAR756 === true, "SUPPRESSED");
  const cutoff = iso(civil(new Date(stamp)));
  try {
    if (name === "get_financial_summary") return await finance(db, s, a, cutoff);
    if (name === "get_commercial_analytics") return await sales(db, s, a, cutoff);
    const available = allowed(s);
    const definitions = ["Valores em centavos por registro. Frações sem arredondar. Nulo por denominador zero ou campo inaplicável. Datas civis em São Paulo."];
    if (available.includes("get_commercial_analytics")) definitions.push("createdAt para desempenho da safra criada, startDate para eventos. Conversão = aprovadas / propostas. Sem data de aprovação. perGuestCents usa só aprovadas com convidados positivos. Quartis por padrão, comparação fixa em 500000 e 1000000 centavos. Convidados 0-50, 51-100, 101-150, 151+.");
    if (available.includes("get_financial_summary")) definitions.push("flow por pagamento. cohort por evento aprovado. Contratado + crédito = aplicado + saldo. Antecipação anterior ao dia do evento. Sem atraso comprovado.");
    if (available.includes("get_lead_time")) definitions.push("get_lead_time (2.0): year da criação, basis=proposal. Dias civis até o evento de propostas aprovadas. Sem data de assinatura. Faixas 0–7, 8–30, 31–90 e 91+.");
    if (available.includes("get_visit_analytics")) definitions.push("get_visit_analytics (2.0): year da visita. Conversão = aprovadas / propostas distintas com visita vinculada já iniciada. Não comprova presença nem efeito da visita.");
    if (available.includes("get_pricing")) definitions.push("get_pricing 2.2: tarifa base e efetiva por data em centavos. Piso separado. Não simula total.");
    if (available.includes("get_service_catalog")) definitions.push("get_service_catalog 2.2: valores unitários, obrigatoriedade e menu em texto sob pedido. Confirme valores zero.");
    for(const op of available) if(agendaHints[op]) definitions.push(op+" "+agendaHints[op]);
    return { data: { available, definitions } };
  } catch (error) { if (error instanceof RangeError) throw new Failure("NO_COVERAGE"); throw error }
}
