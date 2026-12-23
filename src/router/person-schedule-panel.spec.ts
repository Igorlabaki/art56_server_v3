import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({
    permissions: "VIEW_PROPOSAL_INFO",
    proposal: vi.fn(),
    personList: vi.fn(),
    scheduleList: vi.fn(),
    venue: vi.fn(),
    membership: vi.fn(),
}));

vi.mock("../services/prisma-client", () => ({
    default: {
        proposal: { findUnique: scope.proposal },
        venue: { findUnique: scope.venue },
        userVenuePermission: { findFirst: scope.membership },
        person: { findMany: scope.personList, findFirst: vi.fn(), delete: vi.fn(), create: vi.fn(), update: vi.fn(), createMany: vi.fn() },
        schedule: { findMany: scope.scheduleList, findFirst: vi.fn(), delete: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
}));

import { personRoutes } from "./person";
import { scheduleRoutes } from "./schedule";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";

const proposalId = "7a6974ae-d08f-4b9b-97a4-ccf3998aa7e7";

function routeStack(router: typeof personRoutes, path: string, method: string) {
    const layer = (router as unknown as { stack: { route?: { path: string; stack: { method: string; name: string; handle: (req: Request, res: Response, next: () => void) => unknown }[] } }[] })
        .stack.find((item) => item.route?.path === path);
    return layer?.route?.stack.filter((item) => item.method === method) ?? [];
}

async function runPrivate(
    router: typeof personRoutes,
    path: string,
    method: string,
    req: Partial<Request>,
) {
    const handlers = routeStack(router, path, method).filter((handler) => handler.name !== "ensureAuthenticate");
    const reply = {
        statusCode: 200,
        body: null as unknown,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(body: unknown) {
            this.body = body;
            return this;
        },
        setHeader() {
            return this;
        },
    };

    for (const handler of handlers) {
        let nextCalled = false;
        await handler.handle(req as Request, reply as unknown as Response, () => {
            nextCalled = true;
        });
        if (!nextCalled) break;
    }

    return reply;
}

describe("rotas autenticadas de pessoa e programação", () => {
    beforeEach(() => {
        scope.permissions = "VIEW_PROPOSAL_INFO";
        scope.proposal.mockResolvedValue({
            id: proposalId,
            publicCode: "k7m2abcd",
            venueId: "space",
            guestNumber: 10,
            completeClientName: "Maria Silva",
            personList: [],
            proposalServices: [],
            optionSet: null,
            startDate: new Date("2026-12-23T00:00:00.000Z"),
        });
        scope.venue.mockResolvedValue({ id: "space", name: "Casa", organizationId: "org" });
        scope.membership.mockImplementation(async () => ({ permissions: scope.permissions }));
        scope.personList.mockResolvedValue([]);
        scope.scheduleList.mockResolvedValue([]);
    });

    it("painel sem JWT responde 401", async () => {
        expect(routeStack(personRoutes, "/private/list", "get").map((item) => item.name)).toContain("ensureAuthenticate");
        expect(routeStack(scheduleRoutes, "/private/list", "get").map((item) => item.name)).toContain("ensureAuthenticate");

        const status = vi.fn(() => ({ json: vi.fn() }));
        ensureAuthenticate({ headers: {} } as never, { status } as never, () => {
            throw new Error("nao deveria seguir");
        });
        expect(status).toHaveBeenCalledWith(401);
    });

    it("painel sem permissão responde 403", async () => {
        const person = await runPrivate(personRoutes, "/private/list", "get", {
            headers: {},
            query: { proposalId, type: "GUEST" },
            params: {},
            body: {},
            user: { id: "operator" },
        } as never);
        expect(person.statusCode).toBe(403);

        const schedule = await runPrivate(scheduleRoutes, "/private/list", "get", {
            headers: {},
            query: { proposalId },
            params: {},
            body: {},
            user: { id: "operator" },
        } as never);
        expect(schedule.statusCode).toBe(403);
        expect(scope.personList).not.toHaveBeenCalled();
    });

    it("painel com permissão lê a lista", async () => {
        scope.permissions = "VIEW_PROPOSAL_ATTENDANCE_LIST,VIEW_PROPOSAL_SCHEDULE";
        scope.personList.mockResolvedValue([{ id: "person-a", name: "Ana", proposalId }]);
        scope.scheduleList.mockResolvedValue([{ id: "schedule-a", name: "Cerimonia", proposalId }]);

        const person = await runPrivate(personRoutes, "/private/list", "get", {
            headers: {},
            query: { proposalId, type: "GUEST" },
            params: {},
            body: {},
            user: { id: "operator" },
        } as never);
        expect(person.statusCode).toBe(200);
        expect(person.body).toMatchObject({ success: true, data: { personList: [{ id: "person-a" }] } });

        const schedule = await runPrivate(scheduleRoutes, "/private/list", "get", {
            headers: {},
            query: { proposalId },
            params: {},
            body: {},
            user: { id: "operator" },
        } as never);
        expect(schedule.statusCode).toBe(200);
        expect(schedule.body).toMatchObject({ success: true, data: { scheduleList: [{ id: "schedule-a" }] } });
    });
});
