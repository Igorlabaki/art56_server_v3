import { describe, expect, it } from "vitest";
import { buildCommercialAnalysis, CommercialAnalysisRow } from "./report-commercial-analysis";

function row(partial: Partial<CommercialAnalysisRow> & Pick<CommercialAnalysisRow, "startDate">): CommercialAnalysisRow {
  return {
    endDate: new Date(partial.startDate.getTime() + 4 * 3_600_000),
    createdAt: new Date("2026-01-10T12:00:00-03:00"),
    approved: false,
    totalAmount: 1000,
    basePrice: 800,
    guestNumber: 40,
    eventCategory: "BIRTHDAY",
    trafficSource: "GOOGLE",
    discountPercent: 0,
    discountAmount: 0,
    type: "EVENT",
    proposalServices: [],
    ...partial,
  };
}

describe("buildCommercialAnalysis T-01", () => {
  it("recorta março sem devolver o ano e compara o mesmo mês do ano anterior", () => {
    const current = [
      row({ startDate: new Date("2026-03-08T10:00:00Z"), approved: true, totalAmount: 2000 }),
      row({ startDate: new Date("2026-04-02T10:00:00Z"), approved: true, totalAmount: 9000 }),
    ];
    const previous = [
      row({ startDate: new Date("2025-03-09T10:00:00Z"), approved: true, totalAmount: 1500 }),
      row({ startDate: new Date("2025-07-01T10:00:00Z"), approved: false, totalAmount: 800 }),
    ];

    const annual = buildCommercialAnalysis(current, previous, 2026);
    const march = buildCommercialAnalysis(current, previous, 2026, 3);

    expect(annual.summary.proposals).toBe(2);
    expect(annual.summary.closed).toBe(2);
    expect(march.summary).toMatchObject({
      proposals: 1,
      closed: 1,
      conversion: 1,
      quoteTicket: 2000,
      closedTicket: 2000,
      contractedRevenue: 2000,
    });
    expect(march.summary.previous).toMatchObject({ proposals: 1, closed: 1, contractedRevenue: 1500 });
    expect(march.month).toBe(3);
  });

  it("coloca categoria nula em Sem categoria e Instagram como canal declarado", () => {
    const data = buildCommercialAnalysis([
      row({ startDate: new Date("2026-05-10T10:00:00Z"), eventCategory: null, trafficSource: "INSTAGRAM", approved: true }),
      row({ startDate: new Date("2026-05-11T10:00:00Z"), eventCategory: "WEDDING", trafficSource: "GOOGLE" }),
    ], [], 2026);

    expect(data.dimensions.category).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "NONE", label: "Sem categoria", proposals: 1, closed: 1 }),
      expect.objectContaining({ key: "WEDDING", proposals: 1, closed: 0 }),
    ]));
    expect(data.dimensions.channel.find((item) => item.key === "INSTAGRAM")).toMatchObject({
      label: "Instagram",
      proposals: 1,
      conversion: 1,
    });
  });

  it("usa o domingo do startDate em UTC e a faixa 151+", () => {
    const data = buildCommercialAnalysis([
      row({ startDate: new Date("2026-03-01T22:00:00Z"), guestNumber: 180, approved: true, totalAmount: 5000 }),
    ], [], 2026, 3);

    expect(data.dimensions.weekday).toEqual([
      expect.objectContaining({ key: "7", label: "Domingo", proposals: 1, closed: 1 }),
    ]);
    expect(data.dimensions.guests).toEqual([
      expect.objectContaining({ key: "151+", label: "151 ou mais", proposals: 1 }),
    ]);
  });

  it("devolve taxas nulas quando o denominador é zero e previous nulo sem base", () => {
    const data = buildCommercialAnalysis([], [], 2026, 3);
    expect(data.summary).toMatchObject({
      proposals: 0,
      closed: 0,
      conversion: null,
      quoteTicket: null,
      closedTicket: null,
      contractedRevenue: 0,
      previous: null,
    });
    expect(data.dimensions.category).toEqual([]);
    expect(JSON.stringify(data)).not.toMatch(/proposalId|"id"/);
  });

  it("mantém taxas entre 0 e 1", () => {
    const data = buildCommercialAnalysis([
      row({ startDate: new Date("2026-06-01T10:00:00Z"), approved: true, totalAmount: 3000 }),
      row({ startDate: new Date("2026-06-02T10:00:00Z"), approved: false, totalAmount: 1000 }),
    ], [], 2026);

    expect(data.summary.conversion).toBe(0.5);
    expect(data.summary.quoteTicket).toBe(2000);
    expect(data.summary.closedTicket).toBe(3000);
    expect(data.dimensions.category[0].proposalShare).toBe(1);
    expect(data.dimensions.category[0].revenueShare).toBe(1);
  });
});

describe("buildCommercialAnalysis T-02", () => {
  it("monta faixas de preço pelos quartis do período e encurta quando há poucos valores", () => {
    const data = buildCommercialAnalysis([
      row({ startDate: new Date("2026-02-01T10:00:00Z"), totalAmount: 1000 }),
      row({ startDate: new Date("2026-02-02T10:00:00Z"), totalAmount: 2000 }),
      row({ startDate: new Date("2026-02-03T10:00:00Z"), totalAmount: 3000 }),
      row({ startDate: new Date("2026-02-04T10:00:00Z"), totalAmount: 4000 }),
    ], [], 2026);
    expect(data.dimensions.price.length).toBeGreaterThan(1);
    expect(data.dimensions.price.reduce((sum, item) => sum + item.proposals, 0)).toBe(4);

    const short = buildCommercialAnalysis([
      row({ startDate: new Date("2026-02-01T10:00:00Z"), totalAmount: 1500 }),
      row({ startDate: new Date("2026-02-02T10:00:00Z"), totalAmount: 1500 }),
    ], [], 2026);
    expect(short.dimensions.price).toHaveLength(1);
  });

  it("exclui antecedência negativa e declara a população por createdAt", () => {
    const data = buildCommercialAnalysis([
      row({
        startDate: new Date("2026-05-01T10:00:00Z"),
        createdAt: new Date("2026-05-10T12:00:00-03:00"),
      }),
      row({
        startDate: new Date("2026-05-20T10:00:00Z"),
        createdAt: new Date("2026-05-10T12:00:00-03:00"),
        approved: true,
      }),
    ], [], 2026);

    expect(data.leadTimePopulation).toBe("createdAt");
    expect(data.leadTimeExcluded).toBe(1);
    expect(data.dimensions.leadTime.reduce((sum, item) => sum + item.proposals, 0)).toBe(1);
    expect(data.dimensions.leadTime[0]).toMatchObject({ key: "8-30", closed: 1 });
  });

  it("separa desconto vigente 0 e 10% e soma o valor descontado", () => {
    const data = buildCommercialAnalysis([
      row({ startDate: new Date("2026-07-01T10:00:00Z"), discountPercent: 0, discountAmount: 0 }),
      row({ startDate: new Date("2026-07-02T10:00:00Z"), discountPercent: 10, discountAmount: 200, approved: true, totalAmount: 1800 }),
    ], [], 2026);

    expect(data.discountNote).toMatch(/vigente/);
    expect(data.dimensions.discount.find((item) => item.key === "0")).toMatchObject({ proposals: 1, discountAmount: 0 });
    expect(data.dimensions.discount.find((item) => item.key === "5-10")).toMatchObject({ proposals: 1, closed: 1, discountAmount: 200 });
  });

  it("soma um dia UTC quando o fim é menor que o início e separa pernoite", () => {
    const data = buildCommercialAnalysis([
      row({
        startDate: new Date("2026-08-01T22:00:00Z"),
        endDate: new Date("2026-08-01T02:00:00Z"),
        type: "EVENT",
        approved: true,
        totalAmount: 4000,
        basePrice: 3200,
      }),
      row({
        startDate: new Date("2026-08-10T14:00:00Z"),
        endDate: new Date("2026-08-11T12:00:00Z"),
        type: "OVERNIGHT",
        approved: true,
        totalAmount: 8000,
        basePrice: 7000,
      }),
    ], [], 2026);

    expect(data.dimensions.duration.find((item) => item.key === "0-4")).toMatchObject({
      proposals: 1,
      avgHours: 4,
      revenuePerHour: 1000,
      rentalPerHour: 800,
    });
    expect(data.dimensions.duration.find((item) => item.key === "overnight")).toMatchObject({
      label: "Pernoite",
      proposals: 1,
    });
  });

  it("marca serviço obrigatório versus opcional e deixa amount nulo fora da soma", () => {
    const data = buildCommercialAnalysis([
      row({
        startDate: new Date("2026-09-01T10:00:00Z"),
        guestNumber: 80,
        approved: true,
        proposalServices: [
          { serviceId: "svc-req", name: "Segurança", amount: 500, rpaRequired: true, rpaMinPeople: 50 },
          { serviceId: "svc-opt", name: "DJ", amount: null, rpaRequired: false, rpaMinPeople: null },
        ],
      }),
      row({
        startDate: new Date("2026-09-02T10:00:00Z"),
        guestNumber: 20,
        approved: false,
        proposalServices: [
          { serviceId: "svc-opt", name: "DJ", amount: 300, rpaRequired: false, rpaMinPeople: null },
        ],
      }),
    ], [], 2026);

    expect(data.dimensions.services.find((item) => item.key === "svc-req")).toMatchObject({
      label: "Segurança",
      required: true,
      adhesion: 0.5,
      serviceRevenue: 500,
    });
    expect(data.dimensions.services.find((item) => item.key === "svc-opt")).toMatchObject({
      required: false,
      proposals: 2,
      serviceRevenue: null,
    });
  });
});
