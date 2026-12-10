import { createServer } from "http";
import { AddressInfo } from "net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ensureAuthenticate } from "../../../middleware/ensureAuthenticate";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { createProposalReferralRouter } from "../../../router/proposal-referral";
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import { ReadProposalReferralUseCase } from "./use-case-read-proposal-referral";

function repository(found: boolean) {
    return {
        readReferral: vi.fn(async (venueId: string) => {
            if (!found || venueId !== "A") return null;
            return {
                referrer: { name: "Marina", contactId: "c1" },
                rateBps: 1000,
                secretHash: "segredo",
            };
        }),
    };
}

describe("A7 detalhe da origem", () => {
    it("sem direito nao consulta; sem vinculo omite taxa; com leitura financeira devolve a taxa", async () => {
        const proposals = repository(true);
        const useCase = new ReadProposalReferralUseCase(proposals as unknown as Pick<ProposalRepositoryInterface, "readReferral">);

        await expect(useCase.execute({
            venueId: "A",
            proposalId: "p1",
            includeOrigin: false,
            includeRate: true,
        })).rejects.toBeInstanceOf(HttpForbiddenError);
        expect(proposals.readReferral).not.toHaveBeenCalled();

        await expect(useCase.execute({
            venueId: "B",
            proposalId: "p1",
            includeOrigin: true,
            includeRate: true,
        })).rejects.toBeInstanceOf(HttpResourceNotFoundError);

        const hiddenRate = await useCase.execute({
            venueId: "A",
            proposalId: "p1",
            includeOrigin: true,
            includeRate: false,
        });
        expect(hiddenRate).toEqual({ referrer: { name: "Marina", contactId: "c1" } });
        expect(hiddenRate).not.toHaveProperty("rateBps");

        const withRate = await useCase.execute({
            venueId: "A",
            proposalId: "p1",
            includeOrigin: true,
            includeRate: true,
        });
        expect(withRate).toEqual({
            referrer: { name: "Marina", contactId: "c1" },
            rateBps: 1000,
        });
        expect(JSON.stringify(withRate)).not.toMatch(/secret|segredo/);
    });

    it("proposta do espaco sem parceiro devolve referrer nulo", async () => {
        const proposals = {
            readReferral: vi.fn(async () => ({ referrer: null, rateBps: null })),
        };
        const useCase = new ReadProposalReferralUseCase(proposals as unknown as Pick<ProposalRepositoryInterface, "readReferral">);
        await expect(useCase.execute({
            venueId: "A",
            proposalId: "p1",
            includeOrigin: true,
            includeRate: true,
        })).resolves.toEqual({ referrer: null });
    });
});

describe("rota A7", () => {
    const servers: Array<ReturnType<typeof createServer>> = [];

    afterEach(() => {
        for (const server of servers) server.close();
        servers.length = 0;
    });

    async function listen(app: express.Express) {
        const server = createServer(app);
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, resolve));
        return (server.address() as AddressInfo).port;
    }

    it("anonimo recebe 401 e a rota autenticada fica no-store", async () => {
        const app = express();
        app.use("/venues/:venueId/proposals", createProposalReferralRouter());
        const port = await listen(app);
        const anonymous = await fetch(`http://127.0.0.1:${port}/venues/A/proposals/p1/referral`);
        expect(anonymous.status).toBe(401);
        expect(anonymous.headers.get("cache-control")).toBeNull();

        const layer = createProposalReferralRouter().stack.find((entry) => entry.route?.path === "/:proposalId/referral");
        expect(layer).toBeTruthy();
        expect(ensureAuthenticate).toBeTypeOf("function");
    });

    it("casa alheia responde 404 e a taxa nao sai sem a leitura financeira", async () => {
        const proposals = repository(true);
        const useCase = new ReadProposalReferralUseCase(proposals as unknown as Pick<ProposalRepositoryInterface, "readReferral">);
        const app = express();
        app.use("/venues/:venueId/proposals", createProposalReferralRouter({
            authenticate: (req, _res, next) => {
                (req as AuthenticatedRequest).user = { id: "user-1" };
                next();
            },
            access: async (_userId, venueId) => ({
                includeOrigin: venueId === "A" || venueId === "B",
                includeRate: false,
            }),
            read: (input) => useCase.execute(input),
        }));
        const port = await listen(app);
        const foreign = await fetch(`http://127.0.0.1:${port}/venues/B/proposals/p1/referral`);
        const own = await fetch(`http://127.0.0.1:${port}/venues/A/proposals/p1/referral`);
        expect(foreign.status).toBe(404);
        expect(own.status).toBe(200);
        expect(own.headers.get("cache-control")).toBe("private, no-store");
        expect(own.headers.get("referrer-policy")).toBe("no-referrer");
        expect(await own.json()).toEqual({ referrer: { name: "Marina", contactId: "c1" } });
        expect(JSON.stringify(await foreign.json())).not.toMatch(/Marina|rateBps|segredo/);
    });
});
