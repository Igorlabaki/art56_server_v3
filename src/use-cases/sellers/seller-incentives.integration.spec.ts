import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { partnerPublicCode } from "../../functions/partner-credential";
import { partnerCodeDigest } from "../../functions/partner-link";
import { PrismaDateEventRepository } from "../../repositories/in-prisma/date-event-in-prisma-repository";
import { PrismaPortalStore } from "../../repositories/in-prisma/partner-portal-in-prisma-repository";
import { saveSnapshot } from "../partners/attribute";
import { loginSellerAccount } from "./seller-account";
import { acceptSellerIncentive, listSellerIncentives, publishSellerIncentive, setSellerCategoryRate } from "./seller-incentives";

const url = process.env.SELLER_MARKET_FIXTURE_URL;
if (url) {
    const target = new URL(url);
    if (target.protocol !== "mysql:" || !["localhost", "127.0.0.1"].includes(target.hostname)
        || !/^\/seller_market_fixture_[a-zA-Z0-9_]+$/.test(target.pathname)) {
        throw new Error("Usar um banco MySQL local descartável seller_market_fixture_*.");
    }
}

describe.skipIf(!url)("incentivos em banco descartável", () => {
    it("valida adesão e apura a melhor oferta da categoria no fechamento da agenda", async () => {
        const db = new PrismaClient({ datasourceUrl: url });
        vi.stubEnv("PARTNER_ACCESS_ENABLED", "true");
        vi.stubEnv("PARTNER_WRITES_ENABLED", "true");
        try {
            const key = randomUUID();
            const organization = await db.organization.create({ data: { name: `Org ${key}` } });
            const venue = await db.venue.create({ data: {
                name: `Casa ${key}`, organizationId: organization.id, street: "Rua de teste", streetNumber: "1",
                neighborhood: "Centro", city: "Curitiba", state: "PR", cep: "00000000", maxGuest: 100,
                hasOvernightStay: false, pricingModel: "PER_DAY",
            } });
            const makeSeller = async (label: string, rateBps: number) => {
                const login = await loginSellerAccount(db, {
                    sub: `${label}:${key}`, email: `${label}-${key}@example.test`, name: label, authoritativeEmail: false,
                });
                const publicCode = partnerPublicCode();
                const partnership = await db.partnership.create({ data: {
                    venueId: venue.id, sellerAccountId: login.account.id, sellerName: label, enabled: true,
                    sellerManaged: true, rateBps, publicCode, publicDigest: partnerCodeDigest(publicCode),
                } });
                return { accountId: login.account.id, scope: { venueId: venue.id, partnershipId: partnership.id }, publicCode };
            };
            const seller = await makeSeller("Vendedor", 800);
            const other = await makeSeller("Outro", 900);
            const category = await db.venueRentalCategory.create({ data: {
                venueId: venue.id, name: "Filmagem", proposalType: "PRODUCTION", unit: "PER_DAY",
                rateCents: 100000, weekdays: "0,1,2,3,4,5,6",
            } });
            await setSellerCategoryRate(db, seller.scope, category.id, 700);
            const terms = {
                name: "Filmagem em dias úteis", rentalCategoryId: category.id, partnershipId: null,
                rateBps: 1100, eventFrom: "2027-01-01", eventThrough: "2027-11-30", weekdays: [1, 2, 3, 4], confirmThrough: null,
            };
            const general = await publishSellerIncentive(db, venue.id, terms);
            const exclusive = await publishSellerIncentive(db, venue.id, { ...terms, partnershipId: seller.scope.partnershipId, rateBps: 1200 });
            await expect(acceptSellerIncentive(db, other.scope, other.accountId, exclusive.id)).rejects.toMatchObject({ status: 404 });
            expect((await listSellerIncentives(db, other.scope, other.accountId)).offers.map(({ id }) => id)).toEqual([general.id]);
            await acceptSellerIncentive(db, seller.scope, seller.accountId, general.id);
            const acceptances = await Promise.all([1, 2].map(() => acceptSellerIncentive(db, seller.scope, seller.accountId, exclusive.id)));
            expect(acceptances[0].id).toBe(acceptances[1].id);

            const startDate = new Date("2027-11-01T12:00:00Z");
            const endDate = new Date("2027-11-01T18:00:00Z");
            const proposal = await db.proposal.create({ data: {
                venueId: venue.id, completeClientName: "Cliente de teste", whatsapp: "11000000000", description: "",
                type: "PRODUCTION", trafficSource: "SELLER", guestNumber: 20, startDate, endDate,
                basePrice: 1000, extraHourPrice: 0, extraHoursQty: 0, totalAmount: 1000, rentalCategoryId: category.id,
            } });
            await db.$transaction((tx) => saveSnapshot(tx, venue.id, proposal.id, {
                referralCode: seller.publicCode, keyHash: Buffer.alloc(32, 1), requestHash: Buffer.alloc(32, 2),
            }, new Date()));
            const portal = new PrismaPortalStore(db);
            expect(await portal.listOrders(seller.scope.partnershipId)).toMatchObject([{ closed: false, rateBps: 1200, rateOrigin: "INCENTIVE" }]);
            await new PrismaDateEventRepository(db).create({
                venueId: venue.id, proposalId: proposal.id, userId: "tester", username: "Teste",
                data: { title: "Filmagem", type: "PRODUCTION", startDate, endDate },
            });
            const commission = await db.partnerCommission.findFirstOrThrow({ where: { venueId: venue.id, referral: { proposalId: proposal.id } } });
            expect(commission).toMatchObject({
                rateBps: 1200, rateOrigin: "INCENTIVE", dueCents: 12000n, rentalCategoryId: category.id,
                incentiveVersionId: exclusive.id, incentiveAcceptanceId: acceptances[0].id,
            });
            const revision = await publishSellerIncentive(db, venue.id, { ...terms, partnershipId: seller.scope.partnershipId, rateBps: 1500 }, exclusive.id);
            const list = await listSellerIncentives(db, seller.scope, seller.accountId);
            expect(list.offers).toContainEqual(expect.objectContaining({ id: revision.id, acceptedAt: null }));
            expect(list.history).toContainEqual(expect.objectContaining({ id: exclusive.id }));
            expect(list.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(list.activeAccepted.map(({ id }) => id)).not.toContain(exclusive.id);
            expect(list.generalRateBps).toBe(800);
            expect(await portal.listOrders(seller.scope.partnershipId)).toMatchObject([{ closed: true, rateBps: 1200, rateOrigin: "INCENTIVE" }]);
        } finally {
            vi.unstubAllEnvs();
            await db.$disconnect();
        }
    }, 30000);
});
