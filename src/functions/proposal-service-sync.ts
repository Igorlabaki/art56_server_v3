export type ProposalServiceWrite =
  | { kind: "preserve" }
  | { kind: "replace" }
  | { kind: "sync" };

export function proposalServiceWrite(
  serviceIds: string[] | undefined,
  hasServiceLines: boolean,
): ProposalServiceWrite {
  if (hasServiceLines) return { kind: "replace" };
  if (serviceIds === undefined) return { kind: "preserve" };
  return { kind: "sync" };
}

export function syncProposalServiceIds(currentServiceIds: string[], serviceIds: string[]) {
  const next = new Set(serviceIds);
  const current = new Set(currentServiceIds);
  return {
    connect: serviceIds.filter((id) => !current.has(id)),
    disconnect: currentServiceIds.filter((id) => !next.has(id)),
  };
}
