import { describe, expect, it } from "vitest";
import { trafficSourceCounts } from "./traffic-source-counts";

describe("contagem de origem", () => {
    it("separa vendedor, indicacao e chatgpt e ignora origem desconhecida", () => {
        const counts = trafficSourceCounts([
            { trafficSource: "SELLER", count: 4 },
            { trafficSource: "FRIEND", count: 2 },
            { trafficSource: "CHATGPT", count: 1 },
            { trafficSource: "INSTAGRAM", count: 3 },
            { trafficSource: "DESCONHECIDA", count: 9 },
        ]);
        expect(counts).toMatchObject({ all: 19, seller: 4, friend: 2, chatgpt: 1, instagram: 3, google: 0 });
        expect(Object.keys(counts)).toEqual(expect.arrayContaining(["seller", "chatgpt", "friend"]));
    });
});
