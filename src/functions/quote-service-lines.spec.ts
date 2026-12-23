import { describe, expect, it } from "vitest";
import { HttpBadRequestError } from "../errors/errors-type/htttp-bad-request-error";
import {
    COURTESY_MESSAGE,
    hasCourtesy,
    quoteServiceLines,
    SERVICE_HOURS_MESSAGE,
    serviceCourtesyMap,
    sumServiceQuote,
} from "./quote-service-lines";

const start = new Date("2026-06-01T18:00:00");
const end = new Date("2026-06-01T22:00:00");

function quote(overrides: Partial<Parameters<typeof quoteServiceLines>[0]> = {}) {
    return quoteServiceLines({
        venueId: "venue-a",
        serviceIds: ["svc"],
        services: [{ id: "svc", venueId: "venue-a", price: 100, pricingType: "FIXED" }],
        guestNumber: 80,
        startDate: start,
        endDate: end,
        ...overrides,
    });
}

describe("quoteServiceLines", () => {
    it("calcula atendimento, meias e cortesias por serviço em centavos", () => {
        const lines = quote({
            guestNumber: 100,
            serviceIds: ["buffet", "bar"],
            services: [
                { id: "buffet", venueId: "venue-a", price: 120, pricingType: "PER_PERSON" },
                { id: "bar", venueId: "venue-a", price: 90, pricingType: "PER_PERSON" },
            ],
            attendance: [{ serviceId: "buffet", half: 15 }, { serviceId: "bar", attended: 70, half: 0 }],
            courtesyByServiceId: { buffet: 5, bar: 10 },
        });
        expect(lines).toMatchObject([
            { quantity: 100, halfQuantity: 15, courtesyQuantity: 5, amount: 10500 },
            { quantity: 70, halfQuantity: 0, courtesyQuantity: 10, amount: 5400 },
        ]);
    });

    it("rejeita meias e cortesias que excedem o atendimento", () => {
        expect(() => quote({
            services: [{ id: "svc", venueId: "venue-a", price: 9.99, pricingType: "PER_PERSON" }],
            attendance: [{ serviceId: "svc", attended: 3, half: 2 }],
            courtesyByServiceId: { svc: 2 },
        })).toThrow(HttpBadRequestError);
    });

    it("soma adicionais de valor fixo e por pessoa apenas uma vez", () => {
        const [line] = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 100, pricingType: "PER_PERSON" }],
            attendance: [{ serviceId: "svc", attended: 60, half: 2 }],
            addOns: { svc: [
                { name: "Estação", pricingType: "FIXED", quantity: 1, unitPriceCents: 80000 },
                { name: "Sobremesa", pricingType: "PER_PERSON", quantity: 15, unitPriceCents: 500 },
            ] },
        });
        expect(line.amount).toBe(6775);
    });
    it("fixo cobra o unitario uma vez", () => {
        const lines = quote();
        expect(lines).toEqual([{
            serviceId: "svc",
            pricingType: "FIXED",
            unitPrice: 100,
            quantity: 1,
            courtesyQuantity: 0,
            amount: 100,
        }]);
        expect(sumServiceQuote(lines)).toBe(100);
    });

    it("por pessoa multiplica pelos convidados", () => {
        const lines = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 40, pricingType: "PER_PERSON" }],
        });
        expect(lines[0]).toMatchObject({ quantity: 80, amount: 3200, unitPrice: 40 });
    });

    it("por hora multiplica pelas horas do evento, inclusive quando o fim cai no dia seguinte", () => {
        const lines = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" }],
            startDate: new Date("2026-06-01T22:00:00"),
            endDate: new Date("2026-06-01T02:00:00"),
        });
        expect(lines[0]).toMatchObject({ quantity: 4, amount: 200 });
    });

    it("duracao 0 gera linha 0", () => {
        const lines = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" }],
            startDate: start,
            endDate: start,
        });
        expect(lines[0]).toMatchObject({ quantity: 0, amount: 0 });
    });

    it("id de outro espaco falha e nao devolve linha", () => {
        expect(() => quote({
            serviceIds: ["svc-outro"],
            services: [{ id: "svc-outro", venueId: "venue-b", price: 10, pricingType: "FIXED" }],
        })).toThrow(HttpBadRequestError);
    });

    it("por hora informada usa o inteiro do mapa mesmo com outra duracao", () => {
        const lines = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" }],
            hoursByServiceId: { svc: 3 },
        });
        expect(lines[0]).toMatchObject({ quantity: 3, amount: 150, unitPrice: 50 });
    });

    it("fixo e por pessoa ignoram o mapa de horas", () => {
        expect(quote({ hoursByServiceId: { svc: 3 } })[0]).toMatchObject({ quantity: 1, amount: 100 });
        const perPerson = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 40, pricingType: "PER_PERSON" }],
            hoursByServiceId: { svc: 3 },
        });
        expect(perPerson[0]).toMatchObject({ quantity: 80, amount: 3200 });
    });

    it("zero so passa quando a duracao do evento tambem e zero", () => {
        expect(quote({
            services: [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" }],
            startDate: start,
            endDate: start,
            hoursByServiceId: { svc: 0 },
        })[0]).toMatchObject({ quantity: 0, amount: 0 });

        expect(() => quote({
            services: [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" }],
            hoursByServiceId: { svc: 0 },
        })).toThrow(HttpBadRequestError);
    });

    it("mapa acima da duracao ainda devolve essa quantidade", () => {
        const lines = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" }],
            hoursByServiceId: { svc: 5 },
        });
        expect(lines[0]).toMatchObject({ quantity: 5, amount: 250 });
    });

    it("fracao continua na frase de inteiro", () => {
        expect(() => quote({
            services: [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" }],
            hoursByServiceId: { svc: 1.5 },
        })).toThrow(SERVICE_HOURS_MESSAGE);
    });

    it("negativo, fracao e 8761 nao devolvem linha", () => {
        const hourly = [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" as const }];
        for (const hours of [-1, 1.5, 8761]) {
            expect(() => quote({
                services: hourly,
                hoursByServiceId: { svc: hours },
            })).toThrow(HttpBadRequestError);
        }
    });

    it("preco negativo falha e preco zero gera linha 0", () => {
        expect(() => quote({
            services: [{ id: "svc", venueId: "venue-a", price: -1, pricingType: "FIXED" }],
        })).toThrow(HttpBadRequestError);

        const lines = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 0, pricingType: "PER_PERSON" }],
        });
        expect(lines[0]).toMatchObject({ quantity: 80, amount: 0 });
    });
});

describe("cortesia em quoteServiceLines", () => {
    const hourly = [{ id: "svc", venueId: "venue-a", price: 50, pricingType: "PER_HOUR" as const }];

    it("6h com 2 de cortesia cobra 4h", () => {
        const lines = quote({
            services: hourly,
            hoursByServiceId: { svc: 6 },
            courtesyByServiceId: { svc: 2 },
        });
        expect(lines[0]).toMatchObject({ quantity: 6, courtesyQuantity: 2, unitPrice: 50, amount: 200 });
    });

    it("100 pessoas com 10 de cortesia cobra 90", () => {
        const lines = quote({
            services: [{ id: "svc", venueId: "venue-a", price: 40, pricingType: "PER_PERSON" }],
            guestNumber: 100,
            courtesyByServiceId: { svc: 10 },
        });
        expect(lines[0]).toMatchObject({ quantity: 100, courtesyQuantity: 10, amount: 3600 });
    });

    it("fixo com 1 de cortesia vale 0", () => {
        const lines = quote({ courtesyByServiceId: { svc: 1 } });
        expect(lines[0]).toMatchObject({ quantity: 1, courtesyQuantity: 1, amount: 0 });
        expect(sumServiceQuote(lines)).toBe(0);
    });

    it("strict recusa fixo com 2, negativo, fracao e acima da quantidade", () => {
        expect(() => quote({ courtesyByServiceId: { svc: 2 } })).toThrow(COURTESY_MESSAGE);
        for (const courtesy of [-1, 1.5, 7]) {
            expect(() => quote({
                services: hourly,
                hoursByServiceId: { svc: 6 },
                courtesyByServiceId: { svc: courtesy },
            })).toThrow(COURTESY_MESSAGE);
        }
    });

    it("clamp reduz a cortesia para a quantidade", () => {
        const lines = quote({
            services: hourly,
            hoursByServiceId: { svc: 3 },
            courtesyByServiceId: { svc: 5 },
            courtesyMode: "clamp",
        });
        expect(lines[0]).toMatchObject({ quantity: 3, courtesyQuantity: 3, amount: 0 });
    });

    it("servico nao selecionado no mapa e ignorado", () => {
        const lines = quote({ courtesyByServiceId: { outro: 3 } });
        expect(lines[0]).toMatchObject({ courtesyQuantity: 0, amount: 100 });
    });

    it("sem mapa tudo fica igual, com cortesia 0", () => {
        const lines = quote({ services: hourly, hoursByServiceId: { svc: 6 } });
        expect(lines[0]).toMatchObject({ quantity: 6, courtesyQuantity: 0, amount: 300 });
    });
});

describe("serviceCourtesyMap e hasCourtesy", () => {
    it("monta o mapa e ignora ausencia", () => {
        expect(serviceCourtesyMap(undefined)).toEqual({});
        expect(serviceCourtesyMap([{ serviceId: "a", quantity: 2 }, { serviceId: "b", quantity: 0 }]))
            .toEqual({ a: 2, b: 0 });
    });

    it("id repetido lanca erro", () => {
        expect(() => serviceCourtesyMap([
            { serviceId: "a", quantity: 1 },
            { serviceId: "a", quantity: 2 },
        ])).toThrow(COURTESY_MESSAGE);
    });

    it("forma invalida lanca erro", () => {
        for (const entries of [
            "x",
            [{ serviceId: "a", quantity: -1 }],
            [{ serviceId: "a", quantity: 1.5 }],
            [{ serviceId: "a", quantity: "2" }],
            [{ serviceId: "a", quantity: 100001 }],
            [{ quantity: 1 }],
            [null],
        ]) {
            expect(() => serviceCourtesyMap(entries)).toThrow(HttpBadRequestError);
        }
    });

    it("hasCourtesy so e verdadeiro com valor acima de 0", () => {
        expect(hasCourtesy({})).toBe(false);
        expect(hasCourtesy({ a: 0 })).toBe(false);
        expect(hasCourtesy({ a: 0, b: 1 })).toBe(true);
        expect(hasCourtesy(undefined)).toBe(false);
    });

    it("copia a composição pública no vínculo e omite foto privada", () => {
        const photoId = "18075b20-55f1-4b66-bbf4-4132150971bd";
        const menu = [{ name: "Entradas", items: [{ name: "Croquete", photoArtworkId: photoId }] }];
        const publicArt = { id: photoId, mimeType: "image/webp" as const, caption: "Croquete", isPublic: true };
        const copied = quote({
            copyComposition: true,
            services: [{
                id: "svc", venueId: "venue-a", price: 145, pricingType: "PER_PERSON", name: "Buffet",
                menu, gallery: [publicArt],
            }],
        });
        expect(copied[0]).toEqual(expect.objectContaining({
            menu, gallery: [publicArt], serviceName: "Buffet", amount: 11600,
        }));
        const privateCopy = quote({
            copyComposition: true,
            services: [{
                id: "svc", venueId: "venue-a", price: 145, pricingType: "PER_PERSON", name: "Buffet",
                menu, gallery: [{ ...publicArt, isPublic: false }],
            }],
        });
        expect(privateCopy[0].menu).toEqual([{ name: "Entradas", items: [{ name: "Croquete" }] }]);
        expect(privateCopy[0].gallery).toEqual([]);
        expect(quote({ services: [{ id: "svc", venueId: "venue-a", price: 145, pricingType: "PER_PERSON", menu }] })[0].menu)
            .toBeUndefined();
    });
});
