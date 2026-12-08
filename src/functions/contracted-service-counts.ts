export function countDistinctApprovedProposals(
  lines: { serviceId: string; proposalId: string }[],
): Map<string, number> {
  const proposals = new Map<string, Set<string>>();
  for (const line of lines) {
    const seen = proposals.get(line.serviceId) ?? new Set<string>();
    seen.add(line.proposalId);
    proposals.set(line.serviceId, seen);
  }
  return new Map([...proposals].map(([serviceId, seen]) => [serviceId, seen.size]));
}
