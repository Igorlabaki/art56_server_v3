import { describe, expect, it, vi } from "vitest";
import { sellerLinkTreeUrl } from "./seller-link-tree";

describe("liberação de Linktree por casa", () => {
    it("emite um link próprio para cada vendedor ativo e conserva os links ao religar", async () => {
        const settings = { linkTreeEnabled: false };
        const otherSettings = { linkTreeEnabled: false };
        const activeSeller = (id: string, venueId = "venue", sellerRecruitment = settings) => ({
            id, venueId, sellerManaged: true, enabled: true, revokedAt: null, sellerName: id,
            contactId: null, contact: null, rateBps: 0, version: 10, linkTreeCode: null as string | null,
            venue: { name: "Casa de Teste", domains: [{ hostname: "casa.example" }], sellerRecruitment },
        });
        const newSeller = { ...activeSeller("new"), enabled: false };
        const sellers = [
            activeSeller("first"), activeSeller("second"), newSeller,
            activeSeller("elsewhere", "other", otherSettings),
        ];
        const write = vi.fn(async ({ where, data }: { where: { id: string }; data: { linkTreeCode: string } }) => {
            sellers.find(({ id }) => id === where.id)!.linkTreeCode = data.linkTreeCode;
        });
        const tx = {
            $queryRaw: async (_sql: TemplateStringsArray, venueId: string) =>
                (venueId === "venue" ? settings : otherSettings).linkTreeEnabled ? [{ venueId }] : [],
            partnership: {
                findUnique: async ({ where: { id } }: { where: { id: string } }) => sellers.find((row) => row.id === id) ?? null,
                update: write,
            },
        };
        const db = { ...tx, $transaction: (run: (store: typeof tx) => unknown) => run(tx) };
        const url = (id: string) => sellerLinkTreeUrl(db as never, id);

        await expect(url("first")).resolves.toBeNull();
        expect(write).not.toHaveBeenCalled();

        settings.linkTreeEnabled = true;
        const first = await url("first");
        const second = await url("second");
        expect(first).toMatch(/^https:\/\/casa\.example\/links\?indicacaoLinktree=[\w-]{22}$/);
        expect(second).toMatch(/^https:\/\/casa\.example\/links\?indicacaoLinktree=[\w-]{22}$/);
        expect(second).not.toBe(first);
        await expect(url("first")).resolves.toBe(first);
        await expect(url("elsewhere")).resolves.toBeNull();
        await expect(url("new")).resolves.toBeNull();

        newSeller.enabled = true;
        await expect(url("new")).resolves.toContain("indicacaoLinktree=");
        newSeller.enabled = false;
        await expect(url("new")).resolves.toBeNull();

        settings.linkTreeEnabled = false;
        await expect(url("first")).resolves.toBeNull();
        await expect(url("second")).resolves.toBeNull();
        settings.linkTreeEnabled = true;
        await expect(url("first")).resolves.toBe(first);
        expect(write).toHaveBeenCalledTimes(3);
    });
});
