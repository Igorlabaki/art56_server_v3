import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ZodError } from "zod";
import { describe, expect, it } from "vitest";
import {
    parseSellerPublicSignup,
    parseSellerSettings,
    parseSellerUpdate,
    sellerAuditSnapshot,
    sellerListMatch,
    sellerListQuerySchema,
    sellerListSummary,
    sellerPageWhere,
    sellerSummaryWhere,
    serializeSellerCommercial,
    serializeSellerDetail,
    type SellerCommercialRow,
    type SellerDetailRow,
} from "./sellers";

const base = {
    legalName: "Marina Souza Lima",
    whatsapp: "(11) 98888-7777",
    pix: "marina@example.com",
    document: "123.456.789-09",
    partnerContactId: null,
    enabled: true,
    rateBps: 1000,
};

const commercial: SellerCommercialRow = {
    id: "seller-1",
    sellerName: "Marina",
    contactId: null,
    enabled: true,
    rateBps: 1000,
    publicCode: "codigo",
    version: 2,
    contact: null,
};

function detail(extra: Partial<SellerDetailRow> = {}): SellerDetailRow {
    return {
        ...commercial,
        sellerLegalName: null,
        sellerWhatsapp: null,
        sellerEmail: null,
        sellerPix: null,
        sellerDocument: null,
        sellerHolderName: null,
        ...extra,
    };
}

describe("dados para pagar o vendedor", () => {
    it("create sem chave falha a validação que a rota responde 400", () => {
        expect(() => parseSellerSettings({ ...base, pix: "  " })).toThrow(ZodError);
        const router = readFileSync(resolve(__dirname, "../router/sellers.ts"), "utf8");
        expect(router).toMatch(/ZodError[\s\S]*status\(400\)/);
    });

    it("documento mascarado grava sem máscara", () => {
        expect(parseSellerSettings(base).document).toBe("12345678909");
        expect(parseSellerSettings({ ...base, document: "12.345.678/0001-95" }).document).toBe("12345678000195");
        expect(parseSellerSettings({ ...base, document: "12abc34501de35" }).document).toBe("12ABC34501DE35");
    });

    it("titular igual ao nome completo grava nulo", () => {
        expect(parseSellerSettings({ ...base, holderName: "marina souza lima" }).holderName).toBeNull();
        expect(parseSellerSettings({ ...base, holderName: "João Titular" }).holderName).toBe("João Titular");
    });

    it("nome curto vazio copia o nome completo para sellerName", () => {
        expect(parseSellerSettings(base).name).toBe("Marina Souza Lima");
        expect(parseSellerSettings({ ...base, name: " Marina " }).name).toBe("Marina");
    });

    it("GET de vendedor antigo serializa os campos nulos", () => {
        expect(serializeSellerDetail(detail())).toMatchObject({
            name: "Marina",
            legalName: null,
            whatsapp: null,
            email: null,
            pix: null,
            document: null,
            holderName: null,
        });
    });

    it("update sem os quatro campos falha a validação", () => {
        expect(() => parseSellerUpdate({ name: "Marina", partnerContactId: null, enabled: true, rateBps: 1000, expectedVersion: 2 })).toThrow(ZodError);
    });

    it("lista, portal, extrato e auditoria não carregam a chave", () => {
        expect(Object.keys(serializeSellerCommercial(commercial))).not.toEqual(expect.arrayContaining(["pix", "document", "whatsapp", "legalName"]));
        expect(JSON.stringify(sellerListMatch("Marina"))).not.toMatch(/sellerPix|sellerDocument|sellerWhatsapp/);
        expect(JSON.stringify(sellerListMatch("Marina"))).toContain("sellerLegalName");
        expect(sellerAuditSnapshot({ enabled: true, rateBps: 1000, contactId: null })).toEqual({ enabled: true, rateBps: 1000, linked: false });
        const root = resolve(__dirname, "..");
        const portal = readFileSync(resolve(root, "repositories/in-prisma/partner-portal-in-prisma-repository.ts"), "utf8");
        const settlement = readFileSync(resolve(root, "use-cases/partners/settlement.ts"), "utf8");
        const leaked = /sellerPix|sellerDocument|sellerLegalName|sellerWhatsapp|sellerEmail|sellerHolderName/;
        expect(portal).not.toMatch(leaked);
        expect(settlement).not.toMatch(leaked);
    });

    it("cadastro público nasce inativo e recusa taxa, ativação e parceiro", () => {
        const signup = parseSellerPublicSignup({
            legalName: "Marina Souza Lima",
            whatsapp: "(11) 98888-7777",
            pix: "marina@example.com",
            document: "123.456.789-09",
        });
        expect(signup).toMatchObject({
            name: "Marina Souza Lima",
            enabled: false,
            rateBps: null,
            partnerContactId: null,
            document: "12345678909",
            whatsapp: "11988887777",
        });
        expect(() => parseSellerPublicSignup({ ...signup, enabled: false })).toThrow(ZodError);
        expect(() => parseSellerPublicSignup({
            legalName: "Marina Souza Lima",
            whatsapp: "11988887777",
            pix: "marina@example.com",
            document: "12345678909",
            rateBps: 1000,
        })).toThrow(ZodError);
        expect(() => parseSellerPublicSignup({
            legalName: "Marina Souza Lima",
            whatsapp: "11988887777",
            pix: "marina@example.com",
            document: "12345678909",
            partnerContactId: "contato",
        })).toThrow(ZodError);
    });

    it("lista filtra situacao na pagina e o resumo ignora status, pagina e contagem extra", () => {
        expect(() => sellerListQuerySchema.parse({ status: "arquivado" })).toThrow(ZodError);
        expect(sellerListQuerySchema.parse({})).toMatchObject({ page: 1, status: "all", summary: false });
        expect(sellerListQuerySchema.parse({ summary: "true", status: "active", q: " Ana ", page: "2" })).toMatchObject({
            summary: true,
            status: "active",
            q: "Ana",
            page: 2,
        });
        const pageWhere = sellerPageWhere("venue-1", "Ana", "active");
        const summaryWhere = sellerSummaryWhere("venue-1", "Ana");
        expect(pageWhere).toMatchObject({ venueId: "venue-1", enabled: true });
        expect(pageWhere).toMatchObject(sellerListMatch("Ana"));
        expect(summaryWhere).toEqual({ venueId: "venue-1", ...sellerListMatch("Ana") });
        expect(summaryWhere).not.toHaveProperty("enabled");
        expect(summaryWhere).not.toHaveProperty("skip");
        expect(summaryWhere).not.toHaveProperty("take");
        expect(sellerPageWhere("venue-1", "  ", "inactive")).toEqual({ venueId: "venue-1", enabled: false });
        expect(sellerListSummary(2, 5)).toEqual({ total: 7, active: 2, inactive: 5 });
        const router = readFileSync(resolve(__dirname, "../router/sellers.ts"), "utf8");
        const listHandler = router.slice(router.indexOf('sellerRoutes.get("/",'), router.indexOf('sellerRoutes.get("/partner-options"'));
        const earlyReturn = listHandler.indexOf("if (!summary)");
        const extraCounts = listHandler.indexOf("sellerSummaryWhere");
        expect(earlyReturn).toBeGreaterThan(-1);
        expect(extraCounts).toBeGreaterThan(earlyReturn);
        expect(listHandler.slice(0, earlyReturn)).not.toContain("sellerSummaryWhere");
    });

    it("whatsapp guarda só os dígitos e rejeita chave com espaço", () => {
        expect(parseSellerSettings(base).whatsapp).toBe("11988887777");
        expect(() => parseSellerSettings({ ...base, pix: "chave com espaço" })).toThrow(ZodError);
        expect(() => parseSellerSettings({ ...base, document: "123" })).toThrow(ZodError);
    });
});
