import { DateEventType } from "@prisma/client";

const OWN_BOOKING_TYPES = new Set<DateEventType>([
  DateEventType.EVENT,
  DateEventType.PRODUCTION,
  DateEventType.BARTER,
  DateEventType.OVERNIGHT,
]);

export type NotificationDateAvailability = "available" | "occupied";

export type AvailabilityProposal = {
  id: string;
  startDate: Date;
  endDate: Date;
};

export type AvailabilityEvent = {
  venueId: string;
  proposalId: string | null;
  type: DateEventType;
  startDate: Date;
  endDate: Date;
};

export function notificationDateAvailability(
  proposal: AvailabilityProposal | undefined,
  events: AvailabilityEvent[],
  venueId: string,
): NotificationDateAvailability | null {
  if (!proposal) return null;
  const start = proposal.startDate.getTime();
  const end = proposal.endDate.getTime();
  if (!(start < end)) return null;
  const occupied = events.some((event) =>
    event.venueId === venueId &&
    !(event.proposalId === proposal.id && OWN_BOOKING_TYPES.has(event.type)) &&
    event.startDate.getTime() < end &&
    event.endDate.getTime() > start,
  );
  return occupied ? "occupied" : "available";
}
