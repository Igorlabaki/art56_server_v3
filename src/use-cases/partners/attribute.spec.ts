import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaProposalRepository } from "../../repositories/in-prisma/proposal-in-prisma-repository";
import { CreateProposalInDbParams, ProposalRepositoryInterface } from "../../repositories/interface/proposal-repository-interface";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { HttpUnavailableError } from "../../errors/errors-type/http-unavailable-error";
import { LinkTreeReferralUnavailable } from "../../errors/errors-type/link-tree-referral-unavailable";
import { partnerCodeDigest } from "../../functions/partner-link";
import { CreateProposalPerDayUseCase } from "../proposal/create-proposal-per-day/use-case-create-proposal-per-day";
import { createProposalPerDayRequestParamsSchema } from "../../zod/proposal/create-proposal-per-day-params-schema";
import { createProposalPerPersonRequestParamsSchema } from "../../zod/proposal/create-proposal-per-person-params-schema";
import { markReplay } from "./attribute";

const previousAccess = process.env.PARTNER_ACCESS_ENABLED;
const previousWrites = process.env.PARTNER_WRITES_ENABLED;

beforeEach(() => {
    process.env.PARTNER_ACCESS_ENABLED = "true";
    process.env.PARTNER_WRITES_ENABLED = "true";
});

afterEach(() => {
    restore("PARTNER_ACCESS_ENABLED", previousAccess);
    restore("PARTNER_WRITES_ENABLED", previousWrites);
});

function restore(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

function sameBytes(left?: Uint8Array, right?: Uint8Array) {
    if (!left || !right || left.length !== right.length) return false;
    return Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0;
}

function memory() {
    const proposals: Array<Record<string, any>> = [];
    const referrals: Array<Record<string, any>> = [];
    const submissions: Array<Record<string, any>> = [];
    const partnerships: Array<Record<string, any>> = [];
    const linkTreeVenues = new Set<string>();
    let failLookup = false;
    let seq = 0;
    const snapshot = () => ({
        proposals: proposals.slice(),
        referrals: referrals.slice(),
        submissions: submissions.slice(),
    });
    const restoreState = (saved: ReturnType<typeof snapshot>) => {
        proposals.splice(0, proposals.length, ...saved.proposals);
        referrals.splice(0, referrals.length, ...saved.referrals);
        submissions.splice(0, submissions.length, ...saved.submissions);
    };
    const db = {
        $queryRaw: async (_sql: TemplateStringsArray, digestOrVenueId: Buffer | string, venueId?: string) =>
            typeof digestOrVenueId === "string"
                ? linkTreeVenues.has(digestOrVenueId) ? [{ venueId: digestOrVenueId }] : []
                : partnerships.filter((row) => row.venueId === venueId && sameBytes(row.linkTreeDigest, digestOrVenueId)),
        partnership: {
            findUnique: async ({ where }: { where: { publicDigest?: Buffer; linkTreeDigest?: Buffer } }) => {
                if (failLookup) throw new Error("banco indisponivel");
                return partnerships.find((row) =>
                    sameBytes(row.publicDigest, where.publicDigest) || sameBytes(row.linkTreeDigest, where.linkTreeDigest)) ?? null;
            },
        },
        proposal: {
            create: async ({ data }: { data: Record<string, any> }) => {
                const row = {
                    id: `p${++seq}`,
                    ...data,
                    venueId: data.venueId ?? data.venue?.connect?.id,
                };
                proposals.push(row);
                return row;
            },
            findUnique: async ({ where }: { where: { id: string } }) =>
                proposals.find((row) => row.id === where.id) ?? null,
        },
        referral: {
            create: async ({ data }: { data: Record<string, any> }) => {
                referrals.push(data);
                return data;
            },
        },
        partnerSubmission: {
            findFirst: async ({ where }: { where: { venueId: string; keyHash: Buffer } }) =>
                submissions.find((row) => row.venueId === where.venueId && sameBytes(row.keyHash, where.keyHash)) ?? null,
            create: async ({ data }: { data: Record<string, any> }) => {
                submissions.push(data);
                return data;
            },
        },
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
            const saved = snapshot();
            try {
                return await run(db);
            } catch (error) {
                restoreState(saved);
                throw error;
            }
        },
    };
    return {
        db,
        proposals,
        referrals,
        submissions,
        partnerships,
        linkTreeVenues,
        setFailLookup(value: boolean) { failLookup = value; },
    };
}

function partner(input: {
    venueId: string;
    code: string;
    enabled: boolean;
    rateBps: number | null;
    type?: "SUPPLIER" | "TEAM_MEMBER";
    name?: string;
    version?: number;
}) {
    return {
        id: `part-${input.venueId}-${input.code}`,
        venueId: input.venueId,
        enabled: input.enabled,
        rateBps: input.rateBps,
        version: input.version ?? 4,
        publicDigest: partnerCodeDigest(input.code),
        contact: {
            name: input.name ?? "Marina",
            type: input.type ?? "SUPPLIER",
            venueId: input.venueId,
        },
    };
}

function proposal(extra: Partial<CreateProposalInDbParams> = {}): CreateProposalInDbParams {
    return {
        completeClientName: "Ana",
        endDate: new Date("2026-06-02T18:00:00.000Z"),
        guestNumber: 10,
        startDate: new Date("2026-06-01T18:00:00.000Z"),
        venueId: "Y",
        email: null,
        whatsapp: "11999999999",
        basePrice: 100,
        type: "EVENT",
        description: "Festa",
        totalAmount: 150,
        knowsVenue: false,
        extraHoursQty: 0,
        extraHourPrice: 0,
        trafficSource: "INSTAGRAM",
        serviceIds: [],
        ...extra,
    };
}

const legacyBody = {
    completeClientName: "Ana",
    venueId: "venue-1",
    endHour: "22:00",
    endDay: "2026-06-01",
    startDay: "2026-06-01",
    whatsapp: "11999999999",
    startHour: "18:00",
    guestNumber: "10",
    description: "Festa",
    knowsVenue: false,
    email: "ana@example.com",
    serviceIds: [] as string[],
    type: "BARTER" as const,
    trafficSource: "OTHER" as const,
};

describe("atribuicao na criacao", () => {
    it.each(["createPerDay", "createPerPerson"] as const)(
        "%s atribui Linktree, preserva o replay após revogar e recusa nova tentativa indicada",
        async (create) => {
            delete process.env.PARTNER_ACCESS_ENABLED;
            delete process.env.PARTNER_WRITES_ENABLED;
            const code = "Abcdefghijklmnopqrstu1";
            const state = memory();
            state.linkTreeVenues.add("Y");
            const seller = {
                ...partner({ venueId: "Y", code: "direto", enabled: true, rateBps: 800 }),
                sellerManaged: true, linkTreeDigest: partnerCodeDigest(code) as Buffer | null,
            };
            state.partnerships.push(seller);
            const repository = new PrismaProposalRepository(state.db as never);
            const submit = (extra: Partial<CreateProposalInDbParams> = {}) => repository[create](proposal({
                linkTreeReferralCode: code, submissionKey: "linktree-request", ...extra,
            }));
            await expect(submit({ venueId: "outra" })).rejects.toBeInstanceOf(LinkTreeReferralUnavailable);
            expect(state.proposals).toHaveLength(0);
            const first = await submit();
            expect(first).toMatchObject({ trafficSource: "SELLER" });
            expect(first).not.toHaveProperty("linkTreeReferralCode");
            expect(state.referrals).toMatchObject([{ partnershipId: seller.id, rateBps: 800, sellerIncentives: true }]);
            state.linkTreeVenues.delete("Y");
            await expect(submit()).resolves.toMatchObject({ id: first?.id });
            await expect(submit({ submissionKey: "outro-envio" })).rejects.toBeInstanceOf(LinkTreeReferralUnavailable);
            await expect(submit({ referralCode: "direto" })).rejects.toMatchObject({ statusCode: 400 });
            expect(state.proposals).toHaveLength(1);
            expect(state.referrals).toHaveLength(1);
            await expect(repository[create](proposal({ referralCode: "direto", submissionKey: "pedido-direto" })))
                .resolves.toMatchObject({ trafficSource: "SELLER" });
            expect(state.referrals).toHaveLength(2);
        },
    );
    it("atribui pedido ao vendedor independente sem flag de casa", async () => {
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        delete process.env.SELLER_ENABLED_VENUES;
        const state = memory();
        state.partnerships.push({
            ...partner({ venueId: "Y", code: "vendedor", enabled: true, rateBps: 1000, version: 8 }),
            contactId: null, contact: null, sellerName: "Marina Vendedora", sellerManaged: true,
        });
        const repository = new PrismaProposalRepository(state.db as never);
        const first = await repository.createPerDay(proposal({ referralCode: "vendedor", submissionKey: "independente" }));
        expect(first?.trafficSource).toBe("SELLER");
        expect(state.referrals).toEqual([expect.objectContaining({ partnerLabel: "Marina Vendedora", rateVersion: 8, rateBps: 1000 })]);
        process.env.SELLER_ENABLED_VENUES = "X";
        await repository.createPerDay(proposal({ referralCode: "vendedor", submissionKey: "depois-da-pausa" }));
        expect(state.proposals).toHaveLength(2);
        expect(state.referrals).toHaveLength(2);
    });

    it("C04 codigo de outra casa nao cria vinculo nem revela a origem", async () => {
        const state = memory();
        state.partnerships.push(partner({ venueId: "X", code: "casa-x", enabled: true, rateBps: 1000, name: "Casa X" }));
        state.partnerships.push(partner({ venueId: "Y", code: "casa-y", enabled: true, rateBps: 500, name: "Casa Y" }));
        const repository = new PrismaProposalRepository(state.db as never);
        const created = await repository.createPerDay(proposal({
            referralCode: "casa-x",
            submissionKey: "tentativa-1",
        }));
        expect(created?.venueId).toBe("Y");
        expect(created).not.toHaveProperty("referralCode");
        expect(JSON.stringify(created)).not.toContain("Casa X");
        expect(JSON.stringify(created)).not.toContain("casa-x");
        expect(state.referrals).toHaveLength(0);
        expect(state.submissions[0].response).toEqual({ attributed: false });
        expect(state.proposals[0].totalAmount).toBe(150);
    });

    it("C05 grava indicacao e congela a taxa do fornecedor", async () => {
        const state = memory();
        state.partnerships.push(partner({ venueId: "Y", code: "casa-y", enabled: true, rateBps: 1000, version: 7 }));
        const repository = new PrismaProposalRepository(state.db as never);
        const created = await repository.createPerDay(proposal({
            referralCode: "casa-y",
            submissionKey: "tentativa-2",
        }));
        expect(created?.trafficSource).toBe("SELLER");
        expect(created?.totalAmount).toBe(150);
        expect(state.referrals).toEqual([expect.objectContaining({
            venueId: "Y",
            partnershipId: "part-Y-casa-y",
            proposalId: created?.id,
            rateBps: 1000,
            rateVersion: 7,
            partnerLabel: "Marina",
        })]);
        expect(JSON.stringify(created)).not.toContain("Marina");
        expect(JSON.stringify(created)).not.toContain("1000");
    });

    it("C08 reenvio com a mesma chave nao duplica e corpo divergente conflita", async () => {
        const state = memory();
        state.partnerships.push(partner({ venueId: "Y", code: "casa-y", enabled: true, rateBps: 1000 }));
        const repository = new PrismaProposalRepository(state.db as never);
        const first = await repository.createPerDay(proposal({ referralCode: "casa-y", submissionKey: "mesma" }));
        const second = await repository.createPerDay(proposal({ referralCode: "casa-y", submissionKey: "mesma" }));
        expect(second?.id).toBe(first?.id);
        expect(state.proposals).toHaveLength(1);
        expect(state.referrals).toHaveLength(1);
        expect(state.submissions).toHaveLength(1);
        await expect(repository.createPerDay(proposal({
            referralCode: "casa-y",
            submissionKey: "mesma",
            description: "Outro evento",
        }))).rejects.toBeInstanceOf(HttpConflictError);
        expect(state.proposals).toHaveLength(1);
        expect(state.referrals).toHaveLength(1);
    });

    it("C09 payload sem codigo mantem preco e nao gera obrigacao", async () => {
        const state = memory();
        const repository = new PrismaProposalRepository(state.db as never);
        const created = await repository.createPerDay(proposal());
        const indicated = await repository.createPerDay(proposal({ trafficSource: "FRIEND" }));
        expect(created?.trafficSource).toBe("INSTAGRAM");
        expect(indicated?.trafficSource).toBe("FRIEND");
        expect(created?.totalAmount).toBe(150);
        expect(created?.basePrice).toBe(100);
        expect(state.referrals).toHaveLength(0);
        expect(state.submissions).toHaveLength(0);
        expect(createProposalPerDayRequestParamsSchema.parse(legacyBody).referralCode).toBeUndefined();
        expect(createProposalPerPersonRequestParamsSchema.parse({
            ...legacyBody,
            date: "2026-06-01",
        }).submissionKey).toBeUndefined();
    });

    it("codigo invalido, desativado, de equipe ou 0% segue a politica", async () => {
        const state = memory();
        state.partnerships.push(
            partner({ venueId: "Y", code: "inativo", enabled: false, rateBps: 1000, name: "Inativo" }),
            partner({ venueId: "Y", code: "equipe", enabled: true, rateBps: 1000, type: "TEAM_MEMBER", name: "Equipe" }),
            partner({ venueId: "Y", code: "zero", enabled: true, rateBps: 0, name: "Zero" }),
        );
        const repository = new PrismaProposalRepository(state.db as never);
        await repository.createPerDay(proposal({ referralCode: "nao-existe", submissionKey: "a" }));
        await repository.createPerDay(proposal({ referralCode: "inativo", submissionKey: "b" }));
        await repository.createPerDay(proposal({ referralCode: "equipe", submissionKey: "c" }));
        await repository.createPerDay(proposal({ referralCode: "zero", submissionKey: "d" }));
        expect(state.referrals.map((row) => row.rateBps)).toEqual([0]);
        expect(state.proposals).toHaveLength(4);
        expect(state.proposals.map((row) => row.trafficSource)).toEqual(["SELLER", "SELLER", "SELLER", "SELLER"]);
    });

    it("falha de banco numa indicacao valida nao deixa pedido sem origem", async () => {
        const state = memory();
        state.partnerships.push(partner({ venueId: "Y", code: "casa-y", enabled: true, rateBps: 1000 }));
        state.setFailLookup(true);
        const repository = new PrismaProposalRepository(state.db as never);
        await expect(repository.createPerDay(proposal({
            referralCode: "casa-y",
            submissionKey: "falha",
        }))).rejects.toBeInstanceOf(HttpUnavailableError);
        expect(state.proposals).toHaveLength(0);
        expect(state.referrals).toHaveLength(0);
        expect(state.submissions).toHaveLength(0);
    });
});

describe("retorno da criacao por dia", () => {
    const now = new Date("2026-01-01T15:00:00.000Z");

    function build(
        createPerDay: (params: CreateProposalInDbParams) => Promise<unknown>,
        findLinkTreeReplay?: ProposalRepositoryInterface["findLinkTreeReplay"],
    ) {
        const notification = vi.fn(async () => ({ id: "n1" }));
        const history = vi.fn(async () => ({ id: "h1" }));
        const useCase = new CreateProposalPerDayUseCase(
            { getById: vi.fn() } as never,
            {} as never,
            { getById: vi.fn(async () => ({ id: "venue-1", organizationId: "org-1" })) } as never,
            { getUserVenuePermission: vi.fn(async () => null) } as never,
            { listForQuote: vi.fn(async () => []) } as never,
            { create: history } as never,
            { createPerDay, findLinkTreeReplay } as never,
            { create: notification } as never,
        );
        return { useCase, notification, history };
    }

    it("reenvio nao dispara segunda notificacao", async () => {
        const stored = {
            id: "proposal-1",
            completeClientName: "Ana",
            startDate: new Date("2026-06-01T18:00:00.000Z"),
            endDate: new Date("2026-06-02T18:00:00.000Z"),
            totalAmount: 0,
        };
        markReplay(stored);
        const { useCase, notification, history } = build(async () => stored);
        const response = await useCase.execute({ ...legacyBody, serviceIds: [] }, null, now);
        expect(response.data.id).toBe("proposal-1");
        expect(notification).not.toHaveBeenCalled();
        expect(history).not.toHaveBeenCalled();
    });

    it("retorna o orçamento já gravado quando a data que veio do Linktree já passou", async () => {
        const createPerDay = vi.fn();
        const findLinkTreeReplay = vi.fn().mockResolvedValue({ id: "proposal-linktree" });
        const { useCase, notification, history } = build(createPerDay, findLinkTreeReplay);
        const response = await useCase.execute({
            ...legacyBody, linkTreeReferralCode: "Abcdefghijklmnopqrstu1", submissionKey: "envio-anterior",
        }, null, new Date("2026-07-01T15:00:00.000Z"));
        expect(response.data.id).toBe("proposal-linktree");
        expect(findLinkTreeReplay).toHaveBeenCalledWith(expect.objectContaining({
            submissionKey: "envio-anterior", trafficSource: "SELLER", attributionRequestHash: expect.any(Buffer),
        }));
        expect(createPerDay).not.toHaveBeenCalled();
        expect(notification).not.toHaveBeenCalled();
        expect(history).not.toHaveBeenCalled();
    });

    it("sem codigo mantem o preco legado e o codigo valido nao altera o valor", async () => {
        delete process.env.PARTNER_ACCESS_ENABLED;
        delete process.env.PARTNER_WRITES_ENABLED;
        const seen: CreateProposalInDbParams[] = [];
        const { useCase } = build(async (params) => {
            seen.push(params);
            return {
                id: `p${seen.length}`,
                completeClientName: "Ana",
                startDate: new Date("2026-06-01T18:00:00.000Z"),
                endDate: new Date("2026-06-02T18:00:00.000Z"),
                totalAmount: params.totalAmount,
            };
        });
        await useCase.execute({ ...legacyBody, serviceIds: [], trafficSource: "INSTAGRAM" }, null, now);
        process.env.PARTNER_ACCESS_ENABLED = "true";
        process.env.PARTNER_WRITES_ENABLED = "true";
        await useCase.execute({
            ...legacyBody,
            serviceIds: [],
            trafficSource: "INSTAGRAM",
            referralCode: "casa-y",
            submissionKey: "k1",
        }, null, now);
        expect(seen[0].totalAmount).toBe(seen[1].totalAmount);
        expect(seen[0].basePrice).toBe(seen[1].basePrice);
        expect(seen[0].trafficSource).toBe("INSTAGRAM");
        expect(seen[1].trafficSource).toBe("SELLER");
        expect(seen[0].referralCode).toBeUndefined();
        expect(seen[1].referralCode).toBe("casa-y");
    });

    it("codigo sem chave nao grava", async () => {
        const createPerDay = vi.fn();
        const { useCase } = build(createPerDay);
        await expect(useCase.execute({
            ...legacyBody,
            serviceIds: [],
            referralCode: "casa-y",
        }, null, now)).rejects.toThrow("Informe a chave de envio.");
        expect(createPerDay).not.toHaveBeenCalled();
    });
});
