import { DateEventType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { AvailabilityEvent, notificationDateAvailability } from "./notification-date-availability";

const start = new Date("2027-02-06T18:00:00.000Z");
const end = new Date("2027-02-07T02:00:00.000Z");
const proposal = { id: "proposal-1", startDate: start, endDate: end };

function event(extra: Partial<AvailabilityEvent> = {}): AvailabilityEvent {
  return {
    venueId: "venue-1",
    proposalId: "other",
    type: DateEventType.EVENT,
    startDate: start,
    endDate: end,
    ...extra,
  };
}

describe("disponibilidade da data na notificacao", () => {
  it("data livre fica disponivel", () => {
    expect(notificationDateAvailability(proposal, [], "venue-1")).toBe("available");
  });

  it("compromisso de outro pedido no mesmo intervalo fica ocupado", () => {
    expect(notificationDateAvailability(proposal, [event()], "venue-1")).toBe("occupied");
  });

  it("a reserva do proprio orcamento nao ocupa a data", () => {
    const own = [DateEventType.EVENT, DateEventType.PRODUCTION, DateEventType.BARTER, DateEventType.OVERNIGHT];
    for (const type of own) {
      expect(notificationDateAvailability(proposal, [event({ proposalId: "proposal-1", type })], "venue-1")).toBe("available");
    }
  });

  it("visita do proprio orcamento ainda ocupa", () => {
    expect(notificationDateAvailability(
      proposal,
      [event({ proposalId: "proposal-1", type: DateEventType.VISIT })],
      "venue-1",
    )).toBe("occupied");
  });

  it("dois pedidos no mesmo dia sem compromisso ficam disponiveis", () => {
    const other = { id: "proposal-2", startDate: start, endDate: end };
    expect(notificationDateAvailability(proposal, [], "venue-1")).toBe("available");
    expect(notificationDateAvailability(other, [], "venue-1")).toBe("available");
  });

  it("intervalo invalido ou pedido ausente fica sem status", () => {
    expect(notificationDateAvailability(undefined, [event()], "venue-1")).toBeNull();
    expect(notificationDateAvailability({ ...proposal, endDate: start }, [event()], "venue-1")).toBeNull();
  });

  it("compromisso de outro espaco ou fora do intervalo nao ocupa", () => {
    expect(notificationDateAvailability(proposal, [event({ venueId: "venue-2" })], "venue-1")).toBe("available");
    expect(notificationDateAvailability(
      proposal,
      [event({ startDate: new Date("2027-03-01T18:00:00.000Z"), endDate: new Date("2027-03-02T02:00:00.000Z") })],
      "venue-1",
    )).toBe("available");
  });
});
