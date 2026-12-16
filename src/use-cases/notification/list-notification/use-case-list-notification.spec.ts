import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DateEventType, Notification, NotificationType } from "@prisma/client";
import { handleErrors } from "../../../errors/error-handler";
import { NotificationListDbQuery, NotificationRepositoryInterface } from "../../../repositories/interface/notification-repository-interface";
import { notificationListWhere, notificationSummaryWheres } from "../../../repositories/in-prisma/notification-in-prisma-repository";
import { listNotificationRequestQuerySchema } from "../../../zod/notification/list-notification-query-schema";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { ListNotificationController } from "./controller-list-notification";
import { ListNotificationsUseCase } from "./use-case-list-notification";

const DAY_MS = 24 * 60 * 60 * 1000;

type Row = Pick<Notification, "id" | "venueId" | "content" | "type" | "isRead" | "createdAt" | "proposalId" | "dateEventId"> & {
  sellerId?: string;
  sellerName?: string;
};

function row(index: number, extra: Partial<Row> = {}): Row {
  const n = String(index).padStart(2, "0");
  return {
    id: `n-${n}`,
    venueId: "venue-1",
    content: `Aviso ${n}`,
    type: NotificationType.PROPOSAL,
    isRead: false,
    createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, index)),
    proposalId: `p-${n}`,
    dateEventId: null,
    ...extra,
  };
}

function includes(value: string, term: string) {
  return value.toLowerCase().includes(term.toLowerCase());
}

function matches(item: Row, query: NotificationListDbQuery) {
  if (item.venueId !== query.venueId) return false;
  if (query.q && !includes(item.content, query.q)) return false;
  if (query.type && item.type !== query.type) return false;
  if (query.isRead !== undefined && item.isRead !== query.isRead) return false;
  if (query.sellerId && item.sellerId !== query.sellerId) return false;
  return true;
}

function harness(rows: Row[], dates?: { proposals?: { id: string; startDate: Date; endDate: Date }[]; events?: { venueId: string; proposalId: string | null; type: DateEventType; startDate: Date; endDate: Date }[]; fail?: boolean }) {
  const listCalls: NotificationListDbQuery[] = [];
  const summaryCalls: NotificationListDbQuery[] = [];
  const repository = {
    proposalDateContext: vi.fn(async () => {
      if (dates?.fail) throw new Error("agenda indisponivel");
      return { proposals: dates?.proposals ?? [], events: dates?.events ?? [] };
    }),
    proposalReferrers: vi.fn(async (_venueId: string, ids: string[]) => ids.flatMap((id) => {
      const item = rows.find((row) => row.proposalId === id && row.sellerId && row.sellerName);
      return item?.sellerId && item.sellerName
        ? [{ proposalId: id, partnershipId: item.sellerId, partnerLabel: item.sellerName }]
        : [];
    })),
    referralSellers: vi.fn(async () => {
      const seen = new Map<string, string>();
      for (const item of rows) {
        if (item.sellerId && item.sellerName) seen.set(item.sellerId, item.sellerName);
      }
      return [...seen.entries()].map(([sellerId, name]) => ({ sellerId, name }));
    }),
    list: vi.fn(async (query: NotificationListDbQuery) => {
      listCalls.push(query);
      const all = rows
        .filter((item) => matches(item, query))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
      const start = query.skip ?? 0;
      const items = query.take === undefined ? all : all.slice(start, start + query.take);
      return { items, total: all.length };
    }),
    summarize: vi.fn(async (query: NotificationListDbQuery) => {
      summaryCalls.push(query);
      const now = (query.now ?? new Date()).getTime();
      const all = rows.filter((item) => matches(item, query));
      const inWindow = (item: Row, fromDays: number, toDays = 0) =>
        item.createdAt.getTime() >= now - fromDays * DAY_MS && (toDays === 0 || item.createdAt.getTime() < now - toDays * DAY_MS);
      const unreadBlocked = query.isRead === true;
      return {
        unread: unreadBlocked ? 0 : all.filter((item) => !item.isRead).length,
        last1Day: all.filter((item) => inWindow(item, 1)).length,
        last7Days: all.filter((item) => inWindow(item, 7)).length,
        last30Days: all.filter((item) => inWindow(item, 30)).length,
        previous: {
          last1Day: all.filter((item) => inWindow(item, 2, 1)).length,
          last7Days: all.filter((item) => inWindow(item, 14, 7)).length,
          last30Days: all.filter((item) => inWindow(item, 60, 30)).length,
        },
      };
    }),
  } as unknown as NotificationRepositoryInterface;
  return { listCalls, summaryCalls, useCase: new ListNotificationsUseCase(repository), repository };
}

describe("listar notificacoes", () => {
  it("só consulta o feed comercial com adesão e operador autorizado", async () => {
    const { repository, listCalls } = harness([row(1)]);
    const notice = { ...row(2, { proposalId: null }), type: "SELLER_APPLICATION" as const, applicationId: "application-1" };
    const feed = { list: vi.fn(async () => ({
      items: [notice], total: 12,
      counts: { unread: 2, last1Day: 3, last7Days: 6, last30Days: 8, previous: { last1Day: 2, last7Days: 4, last30Days: 0 } },
    })) };
    const useCase = new ListNotificationsUseCase(repository, feed);
    const query = { venueId: "venue-1", page: 2, summary: true };

    await useCase.execute(query, "viewer-1");
    await useCase.execute({ ...query, includeSellerApplications: true });
    const forbidden = await useCase.execute({ ...query, includeSellerApplications: true, type: "SELLER_APPLICATION" });
    expect(listCalls).toHaveLength(2);
    expect(forbidden).toMatchObject({ count: 0, data: { notificationList: [], summary: { unread: 0 } } });
    expect(feed.list).not.toHaveBeenCalled();

    const mixed = await useCase.execute({ ...query, includeSellerApplications: true }, "viewer-1");
    expect(feed.list).toHaveBeenCalledWith(expect.objectContaining({ userId: "viewer-1", skip: 10, take: 10 }));
    expect(mixed.data.notificationList).toEqual([{ ...notice, dateAvailability: null }]);
    expect(mixed.pagination).toMatchObject({ total: 12, totalPages: 2 });
    expect(mixed.data.summary?.change).toEqual({ last1Day: 50, last7Days: 50, last30Days: null });
  });

  it("pagina de 10 com total do filtro", async () => {
    const { useCase, listCalls } = harness(Array.from({ length: 25 }, (_, index) => row(index + 1)));
    const first = await useCase.execute({ venueId: "venue-1", page: 1, summary: false });
    const third = await useCase.execute({ venueId: "venue-1", page: 3, summary: false });

    expect(first.data.notificationList).toHaveLength(10);
    expect(first.pagination).toEqual({ page: 1, pageSize: 10, total: 25, totalPages: 3 });
    expect(third.data.notificationList).toHaveLength(5);
    expect(third.pagination?.total).toBe(25);
    expect(listCalls[0]).toMatchObject({ skip: 0, take: 10 });
    expect(listCalls[1]).toMatchObject({ skip: 20, take: 10 });
  });

  it("q casa o conteudo", async () => {
    const { useCase } = harness([
      row(1, { content: "Visita da Ana" }),
      row(2, { content: "Orcamento do Bruno" }),
    ]);
    const response = await useCase.execute({ venueId: "venue-1", q: "ana", page: 1, summary: false });
    expect(response.data.notificationList.map((item) => item.id)).toEqual(["n-01"]);
  });

  it("summary.unread e o total nao lido do filtro, nao o tamanho da pagina", async () => {
    const now = new Date("2026-11-05T12:00:00.000Z");
    const rows = [
      ...Array.from({ length: 10 }, (_, index) => row(index + 1, { isRead: true, createdAt: new Date(now.getTime() - DAY_MS) })),
      ...Array.from({ length: 12 }, (_, index) => row(index + 11, { isRead: false, createdAt: new Date(now.getTime() - 2 * DAY_MS) })),
    ];
    const { useCase, summaryCalls } = harness(rows);
    const response = await useCase.execute({ venueId: "venue-1", page: 1, summary: true });

    expect(response.data.notificationList).toHaveLength(10);
    expect(response.pagination?.total).toBe(22);
    expect(response.data.summary?.unread).toBe(12);
    expect(summaryCalls[0]).not.toHaveProperty("skip");
    expect(summaryCalls[0]).not.toHaveProperty("take");
    expect(summaryCalls[0]).toMatchObject({ venueId: "venue-1" });
  });

  it("tipo VISIT conta nas ultimas 24 horas e isRead true zera nao lidas", async () => {
    const now = new Date();
    const { useCase } = harness([
      row(1, { type: NotificationType.VISIT, isRead: false, createdAt: now }),
      row(2, { type: NotificationType.PROPOSAL, isRead: true, createdAt: now }),
    ]);
    const visits = await useCase.execute({ venueId: "venue-1", type: "VISIT", page: 1, summary: true });
    const read = await useCase.execute({ venueId: "venue-1", isRead: true, page: 1, summary: true });

    expect(visits.data.summary?.last1Day).toBe(1);
    expect(visits.data.summary).not.toHaveProperty("proposalsToday");
    expect(visits.data.summary?.unread).toBe(1);
    expect(read.data.summary?.unread).toBe(0);
    expect(read.data.summary?.last1Day).toBe(1);
  });

  it("janelas de 1, 7 e 30 dias seguem rolantes", async () => {
    const now = new Date("2026-12-08T02:30:00.000Z");
    const wheres = notificationSummaryWheres({ venueId: "venue-1" }, now);
    expect(wheres.last1Day.createdAt).toEqual({ gte: new Date(now.getTime() - DAY_MS) });
    expect(wheres.last7Days.createdAt).toEqual({ gte: new Date(now.getTime() - 7 * DAY_MS) });
    expect(wheres.last30Days.createdAt).toEqual({ gte: new Date(now.getTime() - 30 * DAY_MS) });
    expect(wheres).not.toHaveProperty("proposalsToday");
    expect(notificationSummaryWheres({ venueId: "venue-1", type: "VISIT" }, now).last1Day).toMatchObject({ type: "VISIT" });
    expect(notificationSummaryWheres({ venueId: "venue-1", isRead: true }, now).unread).toBeNull();
  });

  it("janelas anteriores de 1, 7 e 30 dias encostam nas atuais sem sobrepor", () => {
    const now = new Date("2026-12-08T02:30:00.000Z");
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const { previous } = notificationSummaryWheres({ venueId: "venue-1" }, now);
    expect(previous.last1Day.createdAt).toEqual({ gte: ago(2), lt: ago(1) });
    expect(previous.last7Days.createdAt).toEqual({ gte: ago(14), lt: ago(7) });
    expect(previous.last30Days.createdAt).toEqual({ gte: ago(60), lt: ago(30) });
    expect(previous).not.toHaveProperty("proposalsToday");
  });

  it("janelas anteriores carregam busca, tipo e leitura", () => {
    const now = new Date("2026-11-05T12:00:00.000Z");
    const filtered = notificationSummaryWheres({ venueId: "venue-1", q: "ana", type: "PROPOSAL", isRead: false }, now).previous;
    for (const where of [filtered.last1Day, filtered.last7Days, filtered.last30Days]) {
      expect(where).toMatchObject({ venueId: "venue-1", content: { contains: "ana" }, type: "PROPOSAL", isRead: false });
    }
    expect(notificationSummaryWheres({ venueId: "venue-1", type: "VISIT" }, now).previous.last1Day).toMatchObject({ type: "VISIT" });
  });

  it("summary.change compara cada periodo com a janela anterior e devolve null sem base", async () => {
    const now = new Date();
    const at = (days: number) => new Date(now.getTime() - days * DAY_MS + 60_000);
    const recent = new Date(now.getTime() - 60 * 60 * 1000);
    const { useCase } = harness([
      ...Array.from({ length: 3 }, (_, index) => row(index + 1, { createdAt: recent })),
      ...Array.from({ length: 2 }, (_, index) => row(index + 4, { createdAt: at(8) })),
      ...Array.from({ length: 5 }, (_, index) => row(index + 6, { type: NotificationType.VISIT, createdAt: at(40) })),
    ]);
    const response = await useCase.execute({ venueId: "venue-1", page: 1, summary: true });

    expect(response.data.summary).toMatchObject({ last1Day: 3, last7Days: 3, last30Days: 5 });
    expect(response.data.summary).not.toHaveProperty("proposalsToday");
    expect(response.data.summary?.change).toEqual({ last1Day: null, last7Days: 50, last30Days: 0 });
    expect(response.data.summary).not.toHaveProperty("previous");
  });

  it("tipo diferente de orcamento nao zera as ultimas 24 horas", async () => {
    const now = new Date();
    const at = (days: number) => new Date(now.getTime() - days * DAY_MS + 60_000);
    const rows = [
      ...Array.from({ length: 4 }, (_, index) => row(index + 1, { createdAt: at(2) })),
      ...Array.from({ length: 2 }, (_, index) => row(index + 5, { createdAt: at(45) })),
      row(7, { type: NotificationType.VISIT, createdAt: new Date(now.getTime() - 60_000) }),
    ];
    const { useCase } = harness(rows);
    const proposals = await useCase.execute({ venueId: "venue-1", type: "PROPOSAL", page: 1, summary: true });
    const visits = await useCase.execute({ venueId: "venue-1", type: "VISIT", page: 1, summary: true });

    expect(proposals.data.summary?.last30Days).toBe(4);
    expect(proposals.data.summary?.last1Day).toBe(0);
    expect(proposals.data.summary?.change.last30Days).toBe(100);
    expect(proposals.data.summary?.change.last1Day).toBe(-100);
    expect(visits.data.summary?.last1Day).toBe(1);
    expect(visits.data.summary).not.toHaveProperty("proposalsToday");
    expect(visits.data.summary?.change).not.toHaveProperty("proposalsToday");
  });

  it("summary sem pagina responde 400 e sem pagina devolve no maximo 25", async () => {
    const { useCase, repository } = harness(Array.from({ length: 30 }, (_, index) => row(index + 1)));
    const response = await useCase.execute({ venueId: "venue-1", summary: false });
    expect(response.data.notificationList).toHaveLength(25);
    expect(response.data.summary).toBeUndefined();
    expect(response).not.toHaveProperty("pagination");
    expect(repository.summarize).not.toHaveBeenCalled();

    try {
      listNotificationRequestQuerySchema.parse({ venueId: "venue-1", summary: "true" });
      throw new Error("deveria recusar");
    } catch (error) {
      expect(handleErrors(error).statusCode).toBe(400);
    }
  });

  it("orcamento com data livre ou ocupada recebe a tag e visita fica sem", async () => {
    const slot = (day: number) => ({
      startDate: new Date(Date.UTC(2027, 1, day, 18)),
      endDate: new Date(Date.UTC(2027, 1, day + 1, 2)),
    });
    const free = slot(6);
    const busy = slot(13);
    const own = slot(20);
    const { useCase, repository } = harness([
      row(1, { proposalId: "free" }),
      row(2, { proposalId: "busy" }),
      row(3, { proposalId: "own" }),
      row(4, { type: NotificationType.VISIT, proposalId: "free" }),
      row(5, { proposalId: null }),
    ], {
      proposals: [
        { id: "free", ...free },
        { id: "busy", ...busy },
        { id: "own", ...own },
      ],
      events: [
        { venueId: "venue-1", proposalId: "someone", type: DateEventType.EVENT, ...busy },
        { venueId: "venue-1", proposalId: "own", type: DateEventType.EVENT, ...own },
      ],
    });
    const response = await useCase.execute({ venueId: "venue-1", page: 1, summary: false });
    const status = Object.fromEntries(response.data.notificationList.map((item) => [item.id, item.dateAvailability]));
    expect(status).toEqual({ "n-01": "available", "n-02": "occupied", "n-03": "available", "n-04": null, "n-05": null });
    expect(repository.proposalDateContext).toHaveBeenCalledWith("venue-1", ["own", "busy", "free"]);
  });

  it("falha da agenda deixa a lista sem tag", async () => {
    const { useCase } = harness([row(1)], { fail: true });
    const response = await useCase.execute({ venueId: "venue-1", page: 1, summary: false });
    expect(response.data.notificationList).toHaveLength(1);
    expect(response.data.notificationList[0].dateAvailability).toBeNull();
  });

  it("ordem por createdAt desempata por id", async () => {
    const createdAt = new Date("2026-11-01T00:00:00.000Z");
    const { useCase } = harness([
      row(1, { id: "n-a", createdAt }),
      row(2, { id: "n-c", createdAt }),
      row(3, { id: "n-b", createdAt: new Date("2026-11-02T00:00:00.000Z") }),
    ]);
    const response = await useCase.execute({ venueId: "venue-1", page: 1, summary: false });
    expect(response.data.notificationList.map((item) => item.id)).toEqual(["n-b", "n-c", "n-a"]);
  });

  it("indicacao de vendedor vira flag e o filtro reduz lista e cards", async () => {
    const createdAt = new Date();
    const rows = [
      row(1, { sellerId: "seller-1", sellerName: "Marina", createdAt }),
      row(2, { sellerId: "seller-2", sellerName: "Caio", createdAt }),
      row(3, { type: NotificationType.VISIT, proposalId: null, createdAt }),
    ];
    const { useCase, listCalls, summaryCalls, repository } = harness(rows);
    const open = await useCase.execute(
      { venueId: "venue-1", page: 1, summary: true, sellers: true },
      undefined,
      { includeOrigin: true },
    );
    expect(open.data.notificationList.find((item) => item.id === "n-01")?.referrer).toEqual({ name: "Marina", sellerId: "seller-1" });
    expect(open.data.notificationList.find((item) => item.id === "n-03")).not.toHaveProperty("referrer");
    expect(open.data.sellerOptions).toEqual([
      { sellerId: "seller-1", name: "Marina" },
      { sellerId: "seller-2", name: "Caio" },
    ]);

    const filtered = await useCase.execute(
      { venueId: "venue-1", page: 1, summary: true, sellerId: "seller-1" },
      undefined,
      { includeOrigin: true },
    );
    expect(filtered.data.notificationList.map((item) => item.id)).toEqual(["n-01"]);
    expect(filtered.pagination?.total).toBe(1);
    expect(filtered.data.summary?.last30Days).toBe(1);
    expect(listCalls.at(-1)).toMatchObject({ sellerId: "seller-1" });
    expect(summaryCalls.at(-1)).toMatchObject({ sellerId: "seller-1" });
    expect(repository.proposalReferrers).toHaveBeenCalled();
  });

  it("sellerId sem origem e recusado e aviso comercial nao ganha flag", async () => {
    const { useCase, repository } = harness([row(1, { sellerId: "seller-1", sellerName: "Marina" })]);
    await expect(useCase.execute(
      { venueId: "venue-1", page: 1, summary: false, sellerId: "seller-1" },
    )).rejects.toBeInstanceOf(HttpForbiddenError);

    const notice = { ...row(2, { proposalId: "p-02", sellerId: "seller-1", sellerName: "Marina" }), type: "SELLER_APPLICATION" as const, applicationId: "application-1" };
    const feed = { list: vi.fn(async () => ({ items: [notice], total: 1, counts: null })) };
    const mixed = new ListNotificationsUseCase(repository, feed);
    const response = await mixed.execute(
      { venueId: "venue-1", page: 1, summary: false, includeSellerApplications: true, sellerId: "seller-1" },
      "viewer-1",
      { includeOrigin: true },
    );
    expect(feed.list).toHaveBeenCalledWith(expect.objectContaining({ sellerId: "seller-1" }));
    expect(response.data.notificationList[0]).not.toHaveProperty("referrer");

    const hidden = await useCase.execute({ venueId: "venue-1", page: 1, summary: false, sellers: true });
    expect(hidden.data.notificationList[0]).not.toHaveProperty("referrer");
    expect(hidden.data).not.toHaveProperty("sellerOptions");

    const controller = new ListNotificationController(useCase, async () => ({ includeOrigin: false }));
    const resp = { set: vi.fn(), status: vi.fn(), json: vi.fn() };
    resp.status.mockReturnValue(resp);
    await controller.handle({
      query: { page: "1", summary: "false", sellerId: "seller-1" },
      params: { venueId: "venue-1" },
      user: { id: "viewer-1" },
    } as never, resp as never);
    expect(resp.status).toHaveBeenCalledWith(403);

    const feedSource = readFileSync(resolve(process.cwd(), "src/repositories/in-prisma/venue-notification-feed.ts"), "utf8");
    expect(feedSource).toContain("LEFT JOIN referral ref ON ref.proposalId = n.proposalId AND ref.venueId = n.venueId");
    expect(feedSource).toContain("feed.sellerId = ${query.sellerId}");
    expect(notificationListWhere({ venueId: "venue-1", sellerId: "seller-1" }).proposal).toEqual({
      is: { referral: { is: { venueId: "venue-1", partnershipId: "seller-1" } } },
    });
  });

  it("query aceita pagina, busca e tipo e nao cria coluna nem indice", () => {
    const parsed = listNotificationRequestQuerySchema.parse({
      venueId: "venue-1",
      page: "2",
      q: "  visita  ",
      type: "VISIT",
      isRead: "false",
      summary: "true",
      pageSize: "50",
    });
    expect(parsed).toMatchObject({
      page: 2,
      q: "visita",
      type: "VISIT",
      isRead: false,
      summary: true,
    });
    expect(parsed).not.toHaveProperty("pageSize");
    expect(() => listNotificationRequestQuerySchema.parse({ venueId: "venue-1", q: "x".repeat(81) })).toThrow();
    expect(() => listNotificationRequestQuerySchema.parse({ venueId: "venue-1", type: "NOPE" })).toThrow();

    const schema = readFileSync(resolve(process.cwd(), "prisma/schema.prisma"), "utf8");
    const model = schema.slice(schema.indexOf("model Notification {"), schema.indexOf("model DateEvent {"));
    expect(model.match(/@@index\(/g)).toHaveLength(3);
    expect(model).toContain("@@index([venueId])");
    expect(model).not.toContain("last1Day");
    expect(model).not.toContain("last7Days");
    expect(model).not.toContain("newProposals");
    expect(model).not.toContain("proposalsToday");
  });
});
