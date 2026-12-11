import { describe, expect, it } from "vitest";
import { handleErrors } from "../../../errors/error-handler";
import { ensureAuthenticate } from "../../../middleware/ensureAuthenticate";
import { proposalRoutes } from "../../../router/proposal";
import { ProposalQuoteAuthorizer } from "../proposal-quote-authorizer";
import { PreparationController } from "./controller";
import type { PreparationState } from "./state";

const updatedAt = "2026-12-11T12:00:00.000Z";

function state(): PreparationState {
    return {
        proposal: { id: "prop-1", venueId: "venue-1", approved: true, updatedAt },
        dates: [{ id: "sexta", type: "EVENT", startDate: new Date("2026-12-11T22:00:00.000Z"), endDate: new Date("2026-12-12T02:00:00.000Z") }],
        lines: [{ lineId: "line-1", serviceId: "srv-1", serviceName: "Serviço A", catalogName: "Catálogo A" }],
        contacts: [
            { id: "ana", venueId: "venue-1", type: "TEAM_MEMBER", name: "Ana" },
            { id: "bia", venueId: "venue-1", type: "TEAM_MEMBER", name: "Bia" },
        ],
        scales: [],
        indications: [],
        tasks: [],
    };
}

function gateway() {
    let current = state();
    return {
        current: () => current,
        async load() { return current; },
        async save(next: PreparationState) { current = next; },
    };
}

function authorizer(grants: Record<string, string>) {
    return new ProposalQuoteAuthorizer(
        { async getById({ venueId }) { return venueId === "venue-1" ? { id: venueId, organizationId: "org-1" } : null; } } as never,
        { async getUserVenuePermission({ userId }) { return grants[userId] ? { permissions: grants[userId] } : null; } } as never,
    );
}

function responseDouble() {
    const captured = { statusCode: 0, body: null as unknown };
    return {
        captured,
        status(code: number) { captured.statusCode = code; return this; },
        json(body: unknown) { captured.body = body; return this; },
    };
}

const paths = [
    { method: "get", path: "/service-preparation/:proposalId" },
    { method: "put", path: "/service-preparation/:proposalId/:serviceId/dates/:dateEventId" },
    { method: "post", path: "/service-preparation/:proposalId/:serviceId/confirm" },
];

describe("rotas da preparação", () => {
    it("as três rotas passam por ensureAuthenticate e sem token respondem 401", () => {
        for (const route of paths) {
            const layer = proposalRoutes.stack.find((item) => item.route?.path === route.path && item.route.methods[route.method]);
            expect(layer?.route?.stack[0]?.handle).toBe(ensureAuthenticate);
            const resp = responseDouble();
            ensureAuthenticate({ headers: {} } as never, resp as never, () => undefined);
            expect(resp.captured.statusCode).toBe(401);
        }
    });

    it("quem só consulta lê e não grava; outro espaço recebe 403", async () => {
        const store = gateway();
        const subject = new PreparationController(authorizer({ viewer: "VIEW_PROPOSAL_INFO", editor: "EDIT_VENUE_PROPOSALS" }), store);
        const view = await subject.read("viewer", "prop-1");
        expect(view.enabled).toBe(true);
        await expect(subject.save("viewer", "prop-1", "srv-1", "sexta", { contactIds: ["ana"] })).rejects.toMatchObject({ statusCode: 403 });
        await expect(subject.read("outsider", "prop-1")).rejects.toMatchObject({ statusCode: 403 });
        expect(store.current().scales.every((scale) => scale.confirmedAt === null && scale.contacts.length === 0)).toBe(true);
    });

    it("quem edita salva e confirma, e o 409 devolve a composição atual", async () => {
        const store = gateway();
        const subject = new PreparationController(authorizer({ editor: "EDIT_VENUE_PROPOSALS" }), store);
        await subject.save("editor", "prop-1", "srv-1", "sexta", { contactIds: ["ana"] });
        await subject.save("editor", "prop-1", "srv-1", "sexta", { contactIds: ["bia"] });
        await expect(subject.confirm("editor", "prop-1", "srv-1", {
            dateEventIds: ["sexta"],
            contactIds: ["ana"],
            versions: { sexta: 1 },
        })).rejects.toMatchObject({ statusCode: 409 });
        try {
            await subject.confirm("editor", "prop-1", "srv-1", {
                dateEventIds: ["sexta"],
                contactIds: ["ana"],
                versions: { sexta: 1 },
            });
        } catch (error) {
            const body = handleErrors(error);
            expect(body.statusCode).toBe(409);
            expect(body.body).toMatchObject({
                current: [{ dateEventId: "sexta", contactIds: ["bia"] }],
            });
        }
        const confirmed = await subject.confirm("editor", "prop-1", "srv-1", {
            dateEventIds: ["sexta"],
            contactIds: ["bia"],
            versions: { sexta: store.current().scales[0].version },
        });
        expect(confirmed.services[0].dates[0].confirmed).toBe(true);
        expect(store.current().proposal?.updatedAt).toBe(updatedAt);
    });
});
