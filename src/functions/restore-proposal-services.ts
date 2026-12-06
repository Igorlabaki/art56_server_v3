export interface RestoreServiceLine {
  serviceId: string;
  pricingType?: string | null;
  unitPrice?: number | null;
  quantity?: number | null;
  courtesyQuantity?: number | null;
  amount?: number | null;
  negotiatedPrice?: boolean;
}

export interface RestoreCopy {
  id: string;
  services: RestoreServiceLine[];
}

export interface StoredServiceLine {
  id: string;
  serviceId: string;
  amount: number | null;
}

export interface RestoreProposalSource {
  proposalId: string;
  selectedOptionId: string | null;
  publishedRevision: number | null;
  published: RestoreCopy[];
  acceptances: { optionId: string; revision: number; services: RestoreServiceLine[] }[];
  currentLines: StoredServiceLine[];
  catalogServiceIds: string[];
}

export interface ServiceLineComplete {
  lineId: string;
  amount: number;
  unitPrice: number | null;
  quantity: number | null;
  pricingType: string | null;
  courtesyQuantity: number;
  negotiatedPrice?: boolean;
}

export interface ProposalServiceRestorePlan {
  proposalId: string;
  skipped: "sem-copia" | "varias-opcoes" | null;
  insert: RestoreServiceLine[];
  complete: ServiceLineComplete[];
  skippedServiceIds: string[];
}

export function restoreCopyFromSnapshot(value: unknown): RestoreCopy | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { input?: { id?: unknown }; services?: unknown };
  if (typeof row.input?.id !== "string" || !Array.isArray(row.services)) return null;
  const services: RestoreServiceLine[] = [];
  for (const line of row.services) {
    if (!line || typeof line !== "object") continue;
    const item = line as RestoreServiceLine;
    if (typeof item.serviceId !== "string") continue;
    services.push({
      serviceId: item.serviceId,
      pricingType: typeof item.pricingType === "string" ? item.pricingType : null,
      unitPrice: typeof item.unitPrice === "number" ? item.unitPrice : null,
      quantity: typeof item.quantity === "number" ? item.quantity : null,
      courtesyQuantity: typeof item.courtesyQuantity === "number" ? item.courtesyQuantity : 0,
      amount: typeof item.amount === "number" ? item.amount : null,
      ...(item.negotiatedPrice === true ? { negotiatedPrice: true } : {}),
    });
  }
  return { id: row.input.id, services };
}

function chooseCopy(source: RestoreProposalSource): { copy: RestoreCopy | null; skipped: ProposalServiceRestorePlan["skipped"] } {
  if (source.selectedOptionId) {
    const accepted = source.publishedRevision === null
      ? undefined
      : source.acceptances.find((row) => row.optionId === source.selectedOptionId && row.revision === source.publishedRevision);
    if (accepted) return { copy: { id: accepted.optionId, services: accepted.services }, skipped: null };
    const published = source.published.find((row) => row.id === source.selectedOptionId);
    if (published) return { copy: published, skipped: null };
    return { copy: null, skipped: "sem-copia" };
  }
  if (source.published.length === 1) return { copy: source.published[0], skipped: null };
  if (source.published.length === 0) return { copy: null, skipped: "sem-copia" };
  return { copy: null, skipped: "varias-opcoes" };
}

function numericAmount(line: RestoreServiceLine): number | null {
  return typeof line.amount === "number" ? line.amount : null;
}

export function planProposalServiceRestore(source: RestoreProposalSource): ProposalServiceRestorePlan {
  const { copy, skipped } = chooseCopy(source);
  if (!copy) {
    return { proposalId: source.proposalId, skipped, insert: [], complete: [], skippedServiceIds: [] };
  }

  const catalog = new Set(source.catalogServiceIds);
  const currentByService = new Map<string, StoredServiceLine[]>();
  for (const line of source.currentLines) {
    const rows = currentByService.get(line.serviceId) ?? [];
    rows.push(line);
    currentByService.set(line.serviceId, rows);
  }

  const insert: RestoreServiceLine[] = [];
  const complete: ServiceLineComplete[] = [];
  const skippedServiceIds: string[] = [];
  const seen = new Set<string>();

  for (const line of copy.services) {
    if (!catalog.has(line.serviceId)) {
      if (!skippedServiceIds.includes(line.serviceId)) skippedServiceIds.push(line.serviceId);
      continue;
    }
    if (seen.has(line.serviceId)) continue;
    seen.add(line.serviceId);
    const current = currentByService.get(line.serviceId) ?? [];
    const copyLines = copy.services.filter((item) => item.serviceId === line.serviceId);
    if (current.length === 0) {
      insert.push(...copyLines);
      continue;
    }
    if (current.some((item) => item.amount !== null && item.amount !== undefined)) continue;
    const priced = copyLines.find((item) => numericAmount(item) !== null);
    if (!priced || numericAmount(priced) === null) continue;
    complete.push({
      lineId: current[0].id,
      amount: numericAmount(priced) as number,
      unitPrice: typeof priced.unitPrice === "number" ? priced.unitPrice : null,
      quantity: typeof priced.quantity === "number" ? priced.quantity : null,
      pricingType: priced.pricingType ?? null,
      courtesyQuantity: priced.courtesyQuantity ?? 0,
      ...(priced.negotiatedPrice ? { negotiatedPrice: true } : {}),
    });
  }

  return { proposalId: source.proposalId, skipped: null, insert, complete, skippedServiceIds };
}
