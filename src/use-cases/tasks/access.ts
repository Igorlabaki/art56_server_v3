import { Prisma } from "@prisma/client";

export class TaskError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export function check(
  ok: unknown,
  message = "Acesso negado.",
  status = 403,
): asserts ok {
  if (!ok) throw new TaskError(message, status);
}
export function rights(raw: string) {
  const p = new Set(raw.split(",").map((x) => x.trim()));
  const edit = p.has("EDIT_VENUE_TASKS");
  const spend = p.has("EDIT_VENUE_EXPENSES");
  return {
    edit,
    view: edit || p.has("VIEW_VENUE_TASKS"),
    spend,
    money: spend || p.has("VIEW_VENUE_EXPENSES"),
    reports: p.has("VIEW_VENUE_ANALYSIS"),
    events: p.has("VIEW_VENUE_EVENTS") || p.has("VIEW_VENUE_CALENDAR"),
  };
}
export async function access(
  db: Prisma.TransactionClient,
  venueId: string,
  actor: string,
) {
  check(typeof venueId === "string" && venueId && actor);
  const venue = await db.venue.findUnique({
    where: { id: venueId },
    select: { organizationId: true },
  });
  check(venue);
  const organizationId = venue.organizationId;
  const row = await db.userVenuePermission.findFirst({
    where: { venueId, userOrganization: { organizationId, userId: actor } },
    select: { permissions: true },
  });
  check(row);
  return { venueId, actor, organizationId, ...rights(row.permissions) };
}
export type Access = Awaited<ReturnType<typeof access>>;
