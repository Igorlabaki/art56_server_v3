import { PrismaClient } from "@prisma/client";
import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";
import { sellerAccountRoutes } from "../../router/seller-marketplace";
import { sellerAuthRoutes } from "../../router/seller-auth";
import { PrismaSellerAuthStore } from "../../repositories/in-prisma/seller-auth-in-prisma-repository";
import { PrismaSellerNoticeStore } from "../../repositories/in-prisma/seller-notice-in-prisma-repository";
import { PrismaNotificationRepository } from "../../repositories/in-prisma/notification-in-prisma-repository";
import { VenueNotificationFeed } from "../../repositories/in-prisma/venue-notification-feed";
import { partnerTokenDigest } from "../../functions/partner-credential";
import { opaqueRef } from "../partners/portal";
import { accountPartnership, loginSellerAccount, sellerAccountForSession } from "./seller-account";
import { createSellerApplication, listApplicationNotices, replySellerApplication, sellerApplicationDetail } from "./seller-applications";
import { discoverSellers, discoverVenues, sellerDiscoveryDetail, updateSellerPublication, updateVenuePublication, venueDiscoveryDetail } from "./seller-discovery";
import { sellerLinkTreeUrl, sellerLinkTreeBudgetHref } from "./seller-link-tree";
import { partnerPublicCode } from "../../functions/partner-credential";
import { partnerCodeDigest } from "../../functions/partner-link";
import { PrismaProposalRepository } from "../../repositories/in-prisma/proposal-in-prisma-repository";
import { LinkTreeReferralUnavailable } from "../../errors/errors-type/link-tree-referral-unavailable";
import { reconcileAgendaObligation } from "../partners/reconcile";

const url = process.env.SELLER_MARKET_FIXTURE_URL;
if (url) {
    const target = new URL(url);
    if (target.protocol !== "mysql:" || !["localhost", "127.0.0.1"].includes(target.hostname) || !/^\/seller_market_fixture_[a-zA-Z0-9_]+$/.test(target.pathname)) {
        throw new Error("A integração de vendedores só admite banco local descartável seller_market_fixture_*.");
    }
}

describe.skipIf(!url)("marketplace em banco descartável", () => {
    const db = new PrismaClient(url ? { datasourceUrl: url } : undefined);
    afterAll(async () => {
        vi.unstubAllEnvs();
        await db.$disconnect();
    });

    async function fixture(label: string) {
        const organization = await db.organization.create({ data: { name: `Org ${label}` } });
        const venue = await db.venue.create({ data: {
            name: `Casa ${label}`, organizationId: organization.id, street: "Rua de teste", streetNumber: "1",
            neighborhood: "Centro", city: "Curitiba", state: "PR", cep: "00000000",
            hasOvernightStay: false, pricingModel: "PER_DAY", maxGuest: 100,
        } });
        const identity = { sub: `fixture:${label}`, name: `Vendedor ${label}`, email: `${label}@example.test`, authoritativeEmail: false };
        const login = await loginSellerAccount(db, identity);
        const seller = { kind: "SELLER" as const, id: login.account.id };
        const house = { kind: "VENUE" as const, id: `manager-${label}`, venueId: venue.id };
        await updateSellerPublication(db, seller.id, { expectedVersion: 0, discoverable: true, shareMetrics: true, city: "Curitiba", state: "PR", displayName: identity.name, eventTypes: "Casamento" });
        await updateVenuePublication(db, venue.id, house.id, { expectedVersion: 0, acceptingApplications: true, shareMetrics: true, shareSellerMetrics: true, eventTypes: "Casamento", rentalRange: "R$ 2 mil a R$ 3 mil" });
        return { login, venue, seller, house, identity };
    }

    it("serializa envio e revogação e conserva a indicação já gravada", async () => {
        const { venue, seller, house } = await fixture("link-tree");
        const publicCode = partnerPublicCode();
        const link = await db.partnership.create({
            data: {
                venueId: venue.id, sellerAccountId: seller.id, sellerManaged: true,
                sellerName: "Vendedor Linktree", enabled: true, rateBps: 850,
                publicCode, publicDigest: partnerCodeDigest(publicCode),
            },
        });
        const change = (enabled: boolean, version: number) =>
            updateVenuePublication(db, venue.id, house.id, {
                expectedVersion: version, linkTreeEnabled: enabled, acceptingApplications: true,
                shareMetrics: true, shareSellerMetrics: true, eventTypes: null, rentalRange: null,
            });
        const granted = await change(true, 1);
        const [linkUrl, repeatedUrl] = await Promise.all([sellerLinkTreeUrl(db, link.id), sellerLinkTreeUrl(db, link.id)]);
        expect(repeatedUrl).toBe(linkUrl);
        const code = new URL(linkUrl!).searchParams.get("indicacaoLinktree")!;
        expect(await sellerLinkTreeBudgetHref(db, venue, code)).toMatchObject({
            attributed: true, href: expect.stringContaining(`/formulario?indicacaoLinktree=${code}`),
        });

        const quotes = new PrismaProposalRepository(db);
        const submit = (submissionKey: string) => quotes.createPerDay({
            venueId: venue.id, linkTreeReferralCode: code, submissionKey,
            completeClientName: "Cliente Teste", whatsapp: "11999999999", email: null,
            guestNumber: 10, startDate: new Date("2030-01-01T18:00:00Z"), endDate: new Date("2030-01-02T10:00:00Z"),
            type: "EVENT", description: "Evento", knowsVenue: false, trafficSource: "OTHER",
            basePrice: 1000, totalAmount: 1000, extraHoursQty: 0, extraHourPrice: 0, serviceIds: [],
        });
        const [first, replay] = await Promise.all([submit("linktree-duplicado"), submit("linktree-duplicado")]);
        if (!first) throw new Error("Orçamento não foi criado.");
        expect(replay?.id).toEqual(first?.id);
        expect(await db.referral.count({ where: { proposalId: first.id, partnershipId: link.id } })).toBe(1);

        const [revoked, racing] = await Promise.all([
            change(false, granted.version),
            submit("linktree-corrida").then((result) => ({ result }), (error: unknown) => ({ error })),
        ]);
        expect(revoked).toMatchObject({ linkTreeEnabled: false });
        await expect(sellerLinkTreeUrl(db, link.id)).resolves.toBeNull();
        if ("error" in racing) expect(racing.error).toBeInstanceOf(LinkTreeReferralUnavailable);
        else {
            if (!racing.result) throw new Error("Orçamento da corrida não foi criado.");
            expect(await db.referral.count({ where: { proposalId: racing.result.id, partnershipId: link.id } })).toBe(1);
        }
        await expect(submit("linktree-depois")).rejects.toBeInstanceOf(LinkTreeReferralUnavailable);
        await expect(submit("linktree-duplicado")).resolves.toMatchObject({ id: first?.id });
        expect(await sellerLinkTreeBudgetHref(db, venue, code)).toMatchObject({
            attributed: false, href: expect.stringMatching(/\/formulario$/),
        });
        await change(true, revoked.version);
        await expect(sellerLinkTreeUrl(db, link.id)).resolves.toBe(linkUrl);

        vi.stubEnv("PARTNER_ACCESS_ENABLED", "true");
        vi.stubEnv("PARTNER_WRITES_ENABLED", "true");
        try {
            await db.$transaction(async (tx) => {
                await tx.dateEvent.create({
                    data: {
                        title: "Reserva Linktree", venueId: venue.id, proposalId: first.id, type: "EVENT",
                        startDate: first.startDate, endDate: first.endDate,
                    },
                });
                const input = { venueId: venue.id, proposalId: first.id };
                expect(await reconcileAgendaObligation(tx, input)).toMatchObject({ status: "DUE" });
                expect(await reconcileAgendaObligation(tx, input)).toMatchObject({ status: "DUE" });
            });
            expect(await db.partnerCommission.findMany({ where: { referral: { proposalId: first.id } } }))
                .toMatchObject([{ status: "DUE", rateBps: 850, dueCents: 8500n }]);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("projeta a proposta recebida no feed com paginação e leitura por operador", async () => {
        const { venue, seller, house, identity } = await fixture("notification-feed");
        const outside = await fixture("notification-outside");
        const feed = new VenueNotificationFeed(db);
        const repository = new PrismaNotificationRepository(db);
        const offer = { venueId: venue.id, sellerAccountId: seller.id, rateBps: 800 };
        const application = await createSellerApplication(db, seller, offer, "notification-feed-first");
        expect(await createSellerApplication(db, seller, offer, "notification-feed-first")).toEqual(application);
        const foreign = await createSellerApplication(db, outside.seller, {
            venueId: outside.venue.id, sellerAccountId: outside.seller.id, rateBps: 800,
        }, "notification-outside-first");
        const notice = await db.sellerApplicationNotice.findFirstOrThrow({
            where: { applicationId: application.applicationId, audience: "VENUE" },
        });
        const foreignNotice = await db.sellerApplicationNotice.findFirstOrThrow({
            where: { applicationId: foreign.applicationId, audience: "VENUE" },
        });
        await db.notification.createMany({
            data: Array.from({ length: 11 }, (_, index) => ({
                id: `test-${notice.id}-${String(index).padStart(2, "0")}`, venueId: venue.id,
                content: "Visita comercial", type: "VISIT", createdAt: notice.createdAt,
            })),
        });
        const params = { venueId: venue.id, userId: house.id, skip: 0, take: 10, now: new Date(), summary: true };
        const first = await feed.list(params);
        const second = await feed.list({ ...params, skip: 10 });
        expect(first.items).toHaveLength(10);
        expect(second.items).toHaveLength(2);
        expect(new Set([...first.items, ...second.items].map(({ id }) => id)).size).toBe(12);
        expect(first).toMatchObject({ total: 12, counts: { unread: 12, last1Day: 12 } });
        const commercial = await feed.list({ ...params, type: "SELLER_APPLICATION", q: identity.name, isRead: false });
        expect(commercial.items).toMatchObject([{ id: notice.id, type: "SELLER_APPLICATION", applicationId: application.applicationId, isRead: false }]);
        expect(await feed.markSellerNoticeRead(venue.id, house.id, foreignNotice.id)).toBe(false);
        expect(await feed.markSellerNoticeRead(venue.id, house.id, notice.id)).toBe(true);
        expect(await feed.markSellerNoticeRead(venue.id, house.id, notice.id)).toBe(true);
        const secondOperator = { ...params, userId: "notification-feed-other-user", type: "SELLER_APPLICATION" as const };
        expect((await feed.list({ ...params, type: "SELLER_APPLICATION", isRead: false })).total).toBe(0);
        expect((await feed.list(secondOperator)).counts?.unread).toBe(1);
        expect(await repository.markUnreadAsRead({
            venueId: venue.id, sellerRead: { userId: secondOperator.userId, cutoff: new Date(notice.createdAt.getTime() - 1) },
        })).toBe(11);
        expect((await feed.list(secondOperator)).counts?.unread).toBe(1);
        const current = { venueId: venue.id, sellerRead: { userId: secondOperator.userId, cutoff: new Date() } };
        expect(await repository.markUnreadAsRead(current)).toBe(1);
        expect(await repository.markUnreadAsRead(current)).toBe(0);
        expect((await feed.list(secondOperator)).counts?.unread).toBe(0);
    });

    it.each([
        ["SELLER", false], ["SELLER", true], ["VENUE", false], ["VENUE", true],
    ] as const)("conclui aceite com origem %s e contraproposta %s", async (side, counter) => {
        const { seller, house, venue, login, identity } = await fixture(`${side.toLowerCase()}-${counter}`);
        const initiating = side === "SELLER" ? seller : house;
        const other = side === "SELLER" ? house : seller;
        expect((await sellerAccountForSession(db, login.session)).id).toBe(seller.id);
        expect((await loginSellerAccount(db, { ...identity, email: "novo@example.test" })).account.id).toBe(seller.id);
        await expect(accountPartnership(db, seller.id, venue.id)).rejects.toMatchObject({ status: 404 });
        const payload = { venueId: venue.id, sellerAccountId: seller.id, rateBps: 1000 };
        const first = await createSellerApplication(db, initiating, payload, "initial-key");
        expect(await createSellerApplication(db, initiating, payload, "initial-key")).toEqual(first);
        await expect(createSellerApplication(db, other, payload, "crossed-key")).rejects.toMatchObject({ code: "OPEN_APPLICATION", applicationId: first.applicationId });
        expect((await listApplicationNotices(db, other, { limit: 20 })).unreadCount).toBe(1);
        let current = first;
        if (counter) {
            current = await replySellerApplication(db, other, {
                applicationId: first.applicationId, action: "counter", rateBps: 850, expectedVersion: 1, offerRevision: 1,
            }, "counter-key");
            await expect(replySellerApplication(db, initiating, {
                applicationId: first.applicationId, action: "counter", rateBps: 750, expectedVersion: 2, offerRevision: 2,
            }, "second-counter")).rejects.toMatchObject({ code: "INVALID_TURN" });
        }
        const responding = counter ? initiating : other;
        const input = { applicationId: current.applicationId, action: "accept" as const, expectedVersion: current.version, offerRevision: current.offerRevision };
        const [a, b] = await Promise.all([
            replySellerApplication(db, responding, input, "accept-key"),
            replySellerApplication(db, responding, input, "accept-key"),
        ]);
        expect(a).toEqual(b);
        expect(a.status).toBe("ACCEPTED");
        const partnership = await accountPartnership(db, seller.id, venue.id);
        const row = await db.partnership.findUniqueOrThrow({ where: { id: partnership.id } });
        expect(row.rateBps).toBe(counter ? 850 : 1000);
        expect(row.sellerActivatedAt).toBeInstanceOf(Date);
        await expect(venueDiscoveryDetail(db, venue.id, seller.id)).resolves.toMatchObject({ hasActivePartnership: true });
        await expect(createSellerApplication(db, seller, payload, "after-accept-key")).rejects.toMatchObject({ code: "ACTIVE_PARTNERSHIP" });
        expect(await db.partnership.count({ where: { venueId: venue.id, sellerAccountId: seller.id } })).toBe(1);
        expect(await db.sellerApplicationEvent.count({ where: { applicationId: first.applicationId, kind: "ACCEPTED" } })).toBe(1);
        expect(await db.sellerApplicationNotice.count({ where: { applicationId: first.applicationId, kind: "ACCEPTED" } })).toBe(2);
        await expect(sellerApplicationDetail(db, { kind: "SELLER", id: "someone-else" }, first.applicationId)).rejects.toMatchObject({ status: 404 });
        await db.partnership.update({ where: { id: row.id }, data: { enabled: false } });
        await expect(accountPartnership(db, seller.id, venue.id)).rejects.toMatchObject({ status: 404 });
        await expect(venueDiscoveryDetail(db, venue.id, seller.id)).resolves.toMatchObject({ hasActivePartnership: false });
    });

    it("recorta as três abas pelo vínculo e concilia repasse e estorno nas duas sessões", async () => {
        const { venue, seller, house, login } = await fixture("seller-reports");
        const other = await fixture("seller-reports-other");
        const activate = async (owner: typeof seller, host: typeof house, key: string) => {
            const offer = await createSellerApplication(db, owner, {
                venueId: host.venueId, sellerAccountId: owner.id, rateBps: 1000,
            }, `initial-${key}`);
            await replySellerApplication(db, host, {
                applicationId: offer.applicationId, action: "accept", expectedVersion: 1, offerRevision: 1,
            }, `accept-${key}`);
            return accountPartnership(db, owner.id, host.venueId);
        };
        const partnership = await activate(seller, house, "main");
        const otherSeller = await activate(other.seller, house, "other-seller");
        const otherHouse = await activate(seller, other.house, "other-house");
        const start = new Date("2026-08-18T15:00:00Z");
        await db.partnership.updateMany({
            where: { id: { in: [partnership.id, otherSeller.id, otherHouse.id] } }, data: { sellerActivatedAt: start },
        });
        const referral = async (venueId: string, partnershipId: string, at: Date) => {
            const eventDate = new Date("2026-12-09T21:00:00Z");
            const proposal = await db.proposal.create({ data: {
                venueId, completeClientName: "Cliente privado", whatsapp: "privado", description: "privado",
                type: "EVENT", trafficSource: "GOOGLE", guestNumber: 20, startDate: eventDate, endDate: eventDate,
                basePrice: 100, extraHourPrice: 10, extraHoursQty: 0, totalAmount: 100, approved: true,
            } });
            return db.referral.create({ data: {
                venueId, partnershipId, proposalId: proposal.id, attributedAt: at, rateBps: 1000,
                rateVersion: 1, partnerLabel: "Fixture",
            } });
        };
        const october = new Date("2026-10-01T03:00:00Z");
        const chosen = await referral(venue.id, partnership.id, october);
        await referral(venue.id, partnership.id, new Date(start.getTime() - 1));
        await referral(venue.id, otherSeller.id, october);
        await referral(other.venue.id, otherHouse.id, october);
        const commission = await db.partnerCommission.create({ data: {
            venueId: venue.id, referralId: chosen.id, cycle: 1, basisCents: 15000n, dueCents: 1500n, rateBps: 1000,
            status: "REVIEW", closedAt: new Date("2026-11-01T03:00:00Z"), activeKey: chosen.id,
        } });
        const ledgerIds = { venueId: venue.id, commissionId: commission.id, amountCents: 1500n, actorId: "fixture" };
        const payment = await db.partnerMovement.create({ data: {
            ...ledgerIds, kind: "PAY", effectiveDate: "2026-11-30", keyHash: Buffer.alloc(32, 1), requestHash: Buffer.alloc(32, 2),
        } });
        await db.partnerMovement.create({ data: {
            ...ledgerIds, kind: "REVERSE", effectiveDate: "2027-01-01", reversesId: payment.id,
            keyHash: Buffer.alloc(32, 3), requestHash: Buffer.alloc(32, 4),
        } });
        await db.sellerSession.create({ data: {
            kind: "PANEL", venueId: venue.id, partnershipId: partnership.id, digest: partnerTokenDigest("reports-legacy"),
            expiresAt: new Date(Date.now() + 60_000),
        } });
        const app = express();
        app.use("/seller-account", sellerAccountRoutes(db));
        app.use("/seller-auth", sellerAuthRoutes(new PrismaSellerAuthStore(db), undefined, undefined, undefined, new PrismaSellerNoticeStore(db)));
        const server = app.listen(0, "127.0.0.1");
        try {
            await once(server, "listening");
            const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const account = (query: string, token = login.session, venueId = venue.id) =>
                fetch(`${origin}/seller-account/spaces/${venueId}/reports?${query}`, { headers: { "x-seller-session": token } });
            const legacy = (query: string) =>
                fetch(`${origin}/seller-auth/reports?${query}`, { headers: { "x-seller-session": "reports-legacy" } });
            for (const read of [account, legacy]) {
                const budget = await (await read("year=2026&month=10&tab=orcamentos")).json();
                expect(budget).toMatchObject({ activeSince: "2026-08-18", data: { indicated: 1, approved: 1, conversionRate: 1 } });
                const annual = await (await read("year=2026&tab=orcamentos")).json();
                expect(annual).toMatchObject({ period: { start: "2026-08-18" }, data: { indicated: 1 } });
                const before = await (await read("year=2026&month=07&tab=orcamentos")).json();
                expect(before).toMatchObject({ status: "before-activation", data: null });
                const event = await (await read("year=2026&month=12&tab=eventos")).json();
                expect(event).toMatchObject({ data: { confirmed: 1, guestCount: 20 } });
                expect(JSON.stringify(event)).not.toContain("Cliente privado");
                const november = await (await read("year=2026&month=11&tab=comissoes")).json();
                expect(november).toMatchObject({ data: { generatedCents: "1500", netReceivedCents: "1500", currentPendingCents: "0", categoryOptions: [{ key: "NONE" }] } });
                expect(JSON.stringify(november)).not.toContain("Cliente privado");
                expect(november.data.statement.items.every((item: { reference: string; eventLabel: string; publicRef: string }) =>
                    item.reference === chosen.id && item.eventLabel === "EVENT" && item.publicRef === opaqueRef(chosen.id))).toBe(true);
                const hidden = await (await read("year=2026&month=11&tab=comissoes&q=cliente&status=PAID")).json();
                expect(hidden.data).toMatchObject({ generatedCents: "1500", netReceivedCents: "1500", categoryOptions: [{ key: "NONE" }] });
                expect(hidden.data.statement.items).toEqual([]);
                const visible = await (await read("year=2026&month=11&tab=comissoes&q=event&category=NONE&status=REVIEW")).json();
                expect(visible.data.statement.items.length).toBeGreaterThan(0);
                expect((await read(`year=2026&month=11&tab=comissoes&cursor=${"ab".repeat(32)}`)).status).toBe(400);
                expect((await read(`year=2026&month=11&tab=comissoes&q=${"a".repeat(101)}`)).status).toBe(400);
                const january = await (await read("year=2027&month=01&tab=comissoes")).json();
                expect(january).toMatchObject({ data: { generatedCents: "0", netReceivedCents: "-1500" } });
                expect(await (await read("year=2026&month=12")).json()).toHaveProperty("requests");
            }
            expect((await account("year=2026&tab=eventos", "invalid")).status).toBe(401);
            expect((await account("year=2026&tab=eventos", other.login.session, other.venue.id)).status).toBe(404);
            await db.partnership.update({ where: { id: partnership.id }, data: { enabled: false } });
            expect((await account("year=2026&tab=eventos")).status).toBe(404);
            expect((await legacy("year=2026&tab=eventos")).status).toBe(401);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it("verifica catálogo, cobertura de métricas e opt-out no detalhe", async () => {
        const { venue, seller, house } = await fixture("metrics");
        const matches = await discoverVenues(db, { limit: 5, q: "Casa metrics", guests: 80 }, seller.id);
        expect(matches.items.map(({ id }) => id)).toEqual([venue.id]);
        expect((await discoverSellers(db, { limit: 5, q: "Vendedor metrics" })).items[0].id).toBe(seller.id);
        const application = await createSellerApplication(db, seller, { sellerAccountId: seller.id, venueId: venue.id, rateBps: 800 }, "metrics-create");
        await replySellerApplication(db, house, {
            action: "accept", applicationId: application.applicationId, expectedVersion: 1, offerRevision: 1,
        }, "metrics-accept");
        const partnership = await accountPartnership(db, seller.id, venue.id);
        const now = new Date();
        const past = new Date(now.getTime() - 100 * 86400000);
        const recent = [5000, 4000, 3000, 2000, 1000].map((age) => new Date(now.getTime() - age));
        for (const createdAt of [...recent, past]) {
            const proposal = await db.proposal.create({ data: {
                venueId: venue.id, completeClientName: "Private fixture", whatsapp: "private", description: "private",
                type: "EVENT", trafficSource: "GOOGLE", guestNumber: 20, startDate: now, endDate: now, createdAt,
                basePrice: 100, extraHourPrice: 10, extraHoursQty: 0, totalAmount: 100,
            } });
            await db.referral.create({ data: { venueId: venue.id, partnershipId: partnership.id, proposalId: proposal.id,
                rateBps: 800, rateVersion: 1, partnerLabel: "Fixture", attributedAt: createdAt } });
            if (createdAt.getTime() === recent[0].getTime()) {
                await db.dateEvent.create({ data: { venueId: venue.id, proposalId: proposal.id, type: "EVENT", title: "Private", startDate: now, endDate: now } });
            }
        }
        const detail = await venueDiscoveryDetail(db, venue.id, seller.id);
        expect(detail.metrics).toMatchObject({ state: "AVAILABLE", requests: 5, closed: 1, conversion: { numerator: 1, denominator: 5 } });
        expect((await sellerDiscoveryDetail(db, seller.id)).metrics).toMatchObject({ state: "AVAILABLE", requests: 5, closed: 1 });
        expect(JSON.stringify(detail)).not.toContain("Private");
        await updateVenuePublication(db, venue.id, house.id, { expectedVersion: 1, acceptingApplications: false, shareMetrics: true, shareSellerMetrics: false, eventTypes: null, rentalRange: null });
        await expect(venueDiscoveryDetail(db, venue.id, seller.id)).rejects.toMatchObject({ status: 404 });
        expect((await sellerDiscoveryDetail(db, seller.id)).metrics.state).toBe("UNAVAILABLE");
        await updateSellerPublication(db, seller.id, { expectedVersion: 1, discoverable: false, shareMetrics: true, city: null, state: null, displayName: "Vendedor", eventTypes: null });
        await expect(sellerDiscoveryDetail(db, seller.id)).rejects.toMatchObject({ status: 404 });
    });

    it("entra pelo HTTP com zero espaços e revoga a sessão global no logout", async () => {
        const app = express();
        app.use(express.json(), sellerAccountRoutes(db, async (credential) => credential === "fixture-credential"
            ? { sub: "fixture:http-empty", email: "empty@example.test", name: "Conta nova", authoritativeEmail: false }
            : null));
        const server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        try {
            const login = await fetch(`${endpoint}/google`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: "fixture-credential" }),
            });
            expect(login.status).toBe(201);
            const { session } = await login.json() as { session: string };
            const request = { headers: { "x-seller-session": session } };
            const spaces = await fetch(`${endpoint}/spaces`, request);
            expect(await spaces.json()).toEqual({ items: [], nextCursor: null });
            expect((await fetch(`${endpoint}/spaces/unknown/overview`, request)).status).toBe(404);
            expect((await fetch(`${endpoint}/logout`, { ...request, method: "POST" })).status).toBe(204);
            expect((await fetch(`${endpoint}/me`, request)).status).toBe(401);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("mantém quem aderiu na busca, detalhe e envio mesmo com variáveis antigas", async () => {
        const allowed = await fixture("pilot-open");
        const outside = await fixture("pilot-hidden");
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("SELLER_ACCOUNT_ENABLED", "false");
        vi.stubEnv("SELLER_MARKETPLACE_ENABLED", "false");
        vi.stubEnv("SELLER_REACTIVATION_ENABLED", "false");
        vi.stubEnv("SELLER_DISCOVERY_MIN_SAMPLE", "2");
        vi.stubEnv("SELLER_PILOT_VENUE_IDS", allowed.venue.id);
        vi.stubEnv("SELLER_PILOT_ACCOUNT_IDS", allowed.seller.id);
        try {
            expect((await discoverVenues(db, { limit: 5, q: "Casa pilot-hidden" }, allowed.seller.id)).items.map(({ id }) => id)).toEqual([outside.venue.id]);
            expect((await discoverSellers(db, { limit: 5, q: "Vendedor pilot-open" })).items.map(({ id }) => id)).toEqual([allowed.seller.id]);
            await expect(venueDiscoveryDetail(db, outside.venue.id, allowed.seller.id)).resolves.toMatchObject({ id: outside.venue.id, hasActivePartnership: false });
            await expect(createSellerApplication(db, allowed.house, { venueId: allowed.venue.id, sellerAccountId: outside.seller.id, rateBps: 700 },
                "outside-pilot")).resolves.toMatchObject({ status: "PENDING_RESPONSE" });
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
