import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { assertSellerActivationEmail } from "../../functions/partner-credential";
import {
    listSellerNotices,
    markSellerNoticesRead,
    recordSellerNotice,
    sellerNoticePhrase,
    sellerNoticeQuery,
    SellerNoticeKind,
    SellerNoticeRow,
} from "./seller-notice";

const KINDS: SellerNoticeKind[] = ["REFERRAL", "COMMISSION_DUE", "COMMISSION_PAID", "COMMISSION_REVIEW", "ACCESS_DISABLED"];

function memory() {
    const rows: SellerNoticeRow[] = [];
    let notices = 0;
    const db = {
        sellerNotice: {
            create: async ({ data }: { data: { partnershipId: string; venueId: string; kind: SellerNoticeKind; sourceKey: string } }) => {
                if (rows.some((row) => row.partnershipId === data.partnershipId && row.sourceKey === data.sourceKey)) {
                    throw { code: "P2002" };
                }
                notices += 1;
                rows.push({
                    ...data,
                    id: `n${rows.length + 1}`,
                    createdAt: `2026-12-12T15:00:0${rows.length}.000Z`,
                    readAt: null,
                });
            },
        },
        notification: {
            create: async () => {
                throw new Error("notification");
            },
        },
    };
    return { db, rows, written: () => notices };
}

describe("avisos do vendedor", () => {
    it("grava os cinco fatos uma vez e não escreve na caixa da equipe", async () => {
        const store = memory();
        for (const kind of KINDS) {
            expect(await recordSellerNotice(store.db, {
                partnershipId: "seller-1",
                venueId: "venue-1",
                kind,
                sourceKey: `fato:${kind}`,
            })).toBe("created");
        }
        expect(await recordSellerNotice(store.db, {
            partnershipId: "seller-1",
            venueId: "venue-1",
            kind: "REFERRAL",
            sourceKey: "fato:REFERRAL",
        })).toBe("exists");
        expect(store.rows).toHaveLength(5);
        expect(store.written()).toBe(5);
        expect(store.rows.map((row) => row.kind)).toEqual(KINDS);
    });

    it("lista só o dono e a marcação de lida não alcança o outro", () => {
        const rows: SellerNoticeRow[] = [
            { id: "a", partnershipId: "seller-1", venueId: "venue-1", kind: "REFERRAL", sourceKey: "r", createdAt: "2026-12-12T15:00:00.000Z", readAt: null },
            { id: "b", partnershipId: "seller-2", venueId: "venue-1", kind: "COMMISSION_PAID", sourceKey: "p", createdAt: "2026-12-12T16:00:00.000Z", readAt: null },
        ];
        const page = listSellerNotices(rows, { partnershipId: "seller-1", read: "unread" });
        expect(page.items.map((item) => item.id)).toEqual(["a"]);
        expect(page.summary).toMatchObject({ total: 1, unread: 1, read: 0 });
        expect(page.items[0].text).toBe("Novo orçamento por indicação");
        const marked = markSellerNoticesRead(rows, "seller-1", ["a", "b"], "2026-12-12T18:00:00.000Z");
        expect(marked.find((row) => row.id === "a")?.readAt).toBe("2026-12-12T18:00:00.000Z");
        expect(marked.find((row) => row.id === "b")?.readAt).toBeNull();
    });

    it("aplica os filtros e os períodos a toda a lista sem alterar a contagem do sino", () => {
        const make = (id: string, hour: number, kind: SellerNoticeKind = "REFERRAL", read = false): SellerNoticeRow => ({
            id, kind, partnershipId: "seller-1", venueId: "venue-1", sourceKey: `referral:${id}`,
            createdAt: `2026-12-${hour < 12 ? "11" : "12"}T${String(hour).padStart(2, "0")}:00:00.000Z`,
            readAt: read ? "2026-12-12T18:00:00.000Z" : null,
        });
        const rows = [make("a", 15), make("b", 15), make("c", 8), make("d", 18, "COMMISSION_PAID"), make("e", 12, "REFERRAL", true)];
        const input = { partnershipId: "seller-1", type: "proposal", read: "unread", q: " ORÇAMENTO ", pageSize: 1, now: new Date("2026-12-12T18:00:00.000Z") } as const;
        const first = listSellerNotices(rows, input);
        const second = listSellerNotices(rows, { ...input, page: 2 });
        expect(first.total).toBe(3);
        expect(first.items.map(({ id }) => id)).toEqual(["b"]);
        expect(second.items.map(({ id }) => id)).toEqual(["a"]);
        expect(first.summary).toEqual(second.summary);
        expect(first.summary).toMatchObject({ unread: 4, last1Day: 2, last7Days: 3, last30Days: 3, change: { last1Day: 100, last7Days: null } });
        const reference = first.items[0].reference!;
        expect(listSellerNotices(rows, { ...input, q: reference.toUpperCase() }).items.map(({ id }) => id)).toEqual(["b"]);
    });

    it("os pontos de gravação existem e ativar sem e-mail recusa", () => {
        const attribute = readFileSync(resolve(__dirname, "../partners/attribute.ts"), "utf8");
        const reconcile = readFileSync(resolve(__dirname, "../partners/reconcile.ts"), "utf8");
        const settlement = readFileSync(resolve(__dirname, "../partners/settlement.ts"), "utf8");
        const sellers = readFileSync(resolve(__dirname, "../../router/sellers.ts"), "utf8");
        const notice = readFileSync(resolve(__dirname, "seller-notice.ts"), "utf8");
        expect(attribute).toContain('kind: "REFERRAL"');
        expect(reconcile).toContain('kind: "COMMISSION_DUE"');
        expect(reconcile).toContain('kind: "COMMISSION_REVIEW"');
        expect(settlement).toContain('kind: "COMMISSION_PAID"');
        expect(sellers).toContain('kind: "ACCESS_DISABLED"');
        expect(sellers).toContain("sellerSession.updateMany");
        expect(notice).not.toContain("notification.create");
        expect(() => assertSellerActivationEmail(true, null)).toThrow(/e-mail/);
        expect(() => assertSellerActivationEmail(false, null)).not.toThrow();
        expect(() => assertSellerActivationEmail(true, "marina@gmail.com")).not.toThrow();
    });

    it("a oferta nova entra em Todos, fica fora de Comissão e a frase não traz taxa", () => {
        const row: SellerNoticeRow = {
            id: "i", partnershipId: "seller-1", venueId: "venue-1", kind: "INCENTIVE_OFFER",
            sourceKey: "incentive:version-1", createdAt: "2026-12-15T15:00:00.000Z", readAt: null,
        };
        const phrase = sellerNoticePhrase("INCENTIVE_OFFER");
        expect(phrase).toBe("Nova oferta de comissão");
        expect(phrase).not.toMatch(/\d|%/);
        expect(sellerNoticeQuery.parse({ type: "incentive" }).type).toBe("incentive");
        expect(listSellerNotices([row], { partnershipId: "seller-1", type: "all" }).items.map((item) => item.text)).toEqual([phrase]);
        expect(listSellerNotices([row], { partnershipId: "seller-1", type: "incentive" }).items).toHaveLength(1);
        expect(listSellerNotices([row], { partnershipId: "seller-1", type: "commission" }).items).toEqual([]);
    });
});
