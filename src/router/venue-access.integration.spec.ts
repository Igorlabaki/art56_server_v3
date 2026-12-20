import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { randomUUID } from "crypto";
import { sign } from "jsonwebtoken";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import prisma from "../services/prisma-client";
import { createVenueAccessRoutes } from "./venue-access";
import { userVenuePermissionRoutes } from "./userVenuePermission";
import { venueRoutes } from "./venue";
import { documentRoutes } from "./document";
import { proposalRoutes } from "./proposal";
import { dateEventRoutes } from "./dateEvent";
import { paymentRoutes } from "./payment";
import { contactRoutes } from "./contact";
import { notificationRoutes } from "./notification";
import { goalRoutes } from "./goal";
import { emailConfigRoutes } from "./email-config";
import { attachmentRoutes } from "./attachment";
import { expenseRoutes } from "./expense";
import { s3Client } from "../services/upload-config-sw";
import { MANAGE_VENUE_ACCESS } from "../use-cases/venue-access/policy";
import { applyTeamBackfill, previewTeamBackfill } from "../use-cases/venue-access/team-backfill";
import { changeVenueAccessInTransaction } from "../use-cases/venue-access/manage";

const targetDatabase = process.env.EVENTHUB_ACCESS_TEST_DATABASE_URL;
const runId = randomUUID().slice(0, 8);
const organizationIds: string[] = [];
const userIds: string[] = [];
let server: Server | undefined;
let address: string;
let secret: string;
const oldJwtSecret = process.env.JWT_SECRET_KEY;
const oldBucket = process.env.AWS_BUCKET_NAME;
const oldRegion = process.env.AWS_REGION;
let organizationId: string;
let house: string;
let otherHouse: string;
let outsideHouse: string;
let admin: string;
let manager: string;
let operator: string;
let outsider: string;
let secondManager: string;
let operatorMembership: string;
let managerAccessId: string;
let proposalId: string;
let documentId: string;

async function createUser(name: string) {
    const user = await prisma.user.create({
        data: { username: name, email: `${name}.${runId}@example.test`, password: "unused-in-fixture" },
    });
    userIds.push(user.id);
    return user.id;
}

async function createHouse(name: string, organizationId: string) {
    const venue = await prisma.venue.create({
        data: { name: `${name}-${runId}`, organizationId, street: "Rua Teste", streetNumber: "1", neighborhood: "Centro",
            city: "Teste", state: "SP", cep: "00000-000", hasOvernightStay: false, pricingModel: "PER_DAY", maxGuest: 100 },
    });
    return venue.id;
}

function request(path: string, actor?: string, options: RequestInit = {}) {
    return fetch(`${address}${path}`, {
        ...options, headers: {
            "Content-Type": "application/json",
            ...(actor && { Authorization: `Bearer ${actor}` }),
            ...options.headers,
        },
    });
}

function token(actor: string) {
    return sign({ id: actor }, secret, { expiresIn: "15m" });
}

describe.skipIf(!targetDatabase)("gestão de acessos com HTTP e banco MySQL descartável", () => {
    beforeAll(async () => {
        const url = new URL(targetDatabase!);
        if (url.protocol !== "mysql:" || url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/eventhub_access_test")
            || process.env.DATABASE_URL !== targetDatabase) {
            throw new Error("Use o mesmo banco descartável em EVENTHUB_ACCESS_TEST_DATABASE_URL e DATABASE_URL.");
        }
        secret = randomUUID();
        process.env.JWT_SECRET_KEY = secret;
        process.env.AWS_BUCKET_NAME = "eventhub-access-local-fixture";
        process.env.AWS_REGION = "us-east-1";
        const organization = await prisma.organization.create({ data: { name: `org-a-${runId}` } });
        organizationId = organization.id;
        organizationIds.push(organization.id);
        const outside = await prisma.organization.create({ data: { name: `org-b-${runId}` } });
        organizationIds.push(outside.id);
        house = await createHouse("principal", organization.id);
        otherHouse = await createHouse("segunda", organization.id);
        outsideHouse = await createHouse("externa", outside.id);
        admin = await createUser("admin");
        manager = await createUser("gestor");
        operator = await createUser("operador");
        outsider = await createUser("externo");
        secondManager = await createUser("segundo-gestor");
        const [adminLink, managerLink, operatorLink, outsideLink, secondManagerLink] = await Promise.all(
            [admin, manager, operator, outsider, secondManager].map((userId) => prisma.userOrganization.create({
                data: { userId, organizationId: userId === outsider ? outside.id : organization.id },
            })),
        );
        operatorMembership = operatorLink.id;
        await prisma.userOrganizationPermission.create({
            data: { userOrganizationId: adminLink.id, permissions: "EDIT_ORG_PERMISSIONS,VIEW_ORG_PERMISSIONS" },
        });
        const managerAccess = await prisma.userVenuePermission.create({
            data: { userOrganizationId: managerLink.id, venueId: house, permissions: `${MANAGE_VENUE_ACCESS},VIEW_VENUE_INFO,VIEW_VENUE_CALENDAR,VIEW_PROPOSAL_DOCUMENTS,VIEW_VENUE_CONTACTS,EDIT_VENUE_CONTACTS,VIEW_PROPOSAL_INFO` },
        });
        managerAccessId = managerAccess.id;
        await prisma.userVenuePermission.createMany({ data: [
            { userOrganizationId: operatorLink.id, venueId: otherHouse, permissions: "VIEW_VENUE_INFO" },
            { userOrganizationId: secondManagerLink.id, venueId: otherHouse, permissions: MANAGE_VENUE_ACCESS },
            { userOrganizationId: outsideLink.id, venueId: outsideHouse, permissions: `${MANAGE_VENUE_ACCESS},VIEW_VENUE_INFO` },
        ] });
        const proposal = await prisma.proposal.create({
            data: { completeClientName: "Cliente de teste", venueId: house, type: "EVENT", trafficSource: "OTHER",
                guestNumber: 10, startDate: new Date("2027-01-06T15:00:00Z"), endDate: new Date("2027-01-06T18:00:00Z"),
                whatsapp: "000000000", description: "Evento de teste", basePrice: 100, extraHoursQty: 0, extraHourPrice: 0, totalAmount: 100 },
        });
        proposalId = proposal.id;
        const document = await prisma.document.create({
            data: { proposalId, title: "Documento de teste", fileType: "PDF",
                imageUrl: "https://eventhub-access-local-fixture.s3.us-east-1.amazonaws.com/documento-de-teste.pdf" },
        });
        documentId = document.id;
        const app = express();
        app.use(express.json());
        app.use("/venues/:venueId/access-users", createVenueAccessRoutes());
        app.use("/userVenuePermission", userVenuePermissionRoutes);
        app.use("/venue", venueRoutes);
        app.use("/proposal", proposalRoutes);
        app.use("/document", documentRoutes);
        app.use("/dateEvent", dateEventRoutes);
        app.use("/payment", paymentRoutes);
        app.use("/contact", contactRoutes);
        app.use("/notification", notificationRoutes);
        app.use("/goal", goalRoutes);
        app.use("/emailConfig", emailConfigRoutes);
        app.use("/attachment", attachmentRoutes);
        app.use("/expense", expenseRoutes);
        await new Promise<void>((resolve) => {
            server = app.listen(0, "127.0.0.1", resolve);
        });
        address = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    }, 30_000);

    afterAll(async () => {
        if (secret) {
            if (oldJwtSecret === undefined) delete process.env.JWT_SECRET_KEY;
            else process.env.JWT_SECRET_KEY = oldJwtSecret;
            if (oldBucket === undefined) delete process.env.AWS_BUCKET_NAME;
            else process.env.AWS_BUCKET_NAME = oldBucket;
            if (oldRegion === undefined) delete process.env.AWS_REGION;
            else process.env.AWS_REGION = oldRegion;
        }
        if (server) {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
        }
        if (organizationIds.length > 0) {
            await prisma.venueAccessAudit.deleteMany({ where: { organizationId: { in: organizationIds } } });
            await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
        }
        if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await prisma.$disconnect();
    });

    it("concede, edita e revoga apenas a casa selecionada com a sessão anterior ainda aberta", async () => {
        const managerSession = token(manager);
        const oldOperatorSession = token(operator);
        const scope = `/venues/${house}/access-users`;
        const houseDetails = `/venue/getById?venueId=${house}&userId=${operator}`;
        expect((await request(scope)).status).toBe(401);
        expect((await request(scope, "token-invalido")).status).toBe(401);
        expect((await request(scope, token(secondManager))).status).toBe(403);
        expect((await request(scope, token(outsider))).status).toBe(403);
        const candidates = await (await request(`${scope}/candidates?search=operador`, managerSession)).json();
        expect(candidates.users).toEqual([{ userId: operator, name: "operador", teamContact: null }]);
        const forbiddenTarget = await request(scope, managerSession, {
            method: "POST", body: JSON.stringify({ userId: outsider, permissions: ["VIEW_VENUE_INFO"] }),
        });
        expect(forbiddenTarget.status).toBe(404);
        const unlinked = await request(scope, managerSession, {
            method: "POST", body: JSON.stringify({ userId: operator, permissions: ["VIEW_VENUE_INFO"] }),
        });
        expect(unlinked.status).toBe(409);
        const existing = await prisma.contact.create({ data: { venueId: house, name: "Pessoa já cadastrada", type: "TEAM_MEMBER" } });
        const history = await prisma.eventServiceScale.create({
            data: {
                venueId: house, proposalId, serviceId: "historical-service", dateEventId: "historical-date", cycle: 1,
                contacts: { create: { contactId: existing.id, position: 0 } },
            },
            select: { contacts: { select: { id: true } } },
        });
        const foreign = await prisma.contact.create({ data: { venueId: otherHouse, name: "Equipe de outra casa", type: "TEAM_MEMBER" } });
        const grantContact = (contactId: string) => request(scope, managerSession, {
            method: "POST", body: JSON.stringify({
                userId: operator, permissions: ["VIEW_VENUE_INFO"], team: { mode: "existing", contactId },
            }),
        });
        expect((await grantContact(foreign.id)).status).toBe(409);
        const competing = await Promise.all([grantContact(existing.id), grantContact(existing.id)]);
        expect(competing.map((item) => item.status)).toEqual([201, 201]);
        const grant = await competing[0].json();
        expect(await competing[1].json()).toEqual(grant);
        const listed = await request(`/contact/list?venueId=${house}&type=TEAM_MEMBER`, managerSession);
        expect((await listed.json()).data.contactList).toContainEqual(expect.objectContaining({ id: existing.id, accessStatus: "USER", whatsapp: null }));
        const preparation = await request(`/proposal/service-preparation/${proposalId}/contacts`, managerSession);
        expect((await preparation.json()).data).toContainEqual({ id: existing.id, name: existing.name, type: "TEAM_MEMBER" });
        expect((await request(`/contact/delete/${existing.id}`, managerSession, { method: "DELETE" })).status).toBe(409);
        expect((await request(houseDetails, oldOperatorSession)).status).toBe(200);
        expect((await request(scope, oldOperatorSession)).status).toBe(403);
        const targetPath = `${scope}/${operator}`;
        const edited = await request(targetPath, managerSession, {
            method: "PATCH", headers: { "If-Match": grant.revision },
            body: JSON.stringify({ permissions: ["VIEW_VENUE_INFO", "VIEW_VENUE_CALENDAR", "VIEW_PROPOSAL_DOCUMENTS"] }),
        });
        expect(edited.status).toBe(200);
        const updated = await edited.json();
        const documentList = await request(`/document/list?proposalId=${proposalId}`, oldOperatorSession);
        expect(documentList.status).toBe(200);
        expect((await documentList.json()).data.documentList[0].imageUrl).toBe(`/document/file/${documentId}`);
        const storage = vi.spyOn(s3Client, "send").mockImplementationOnce(async () => ({
            Body: Readable.from([Buffer.from("documento sintético")]), ContentType: "application/pdf",
        }));
        try {
            const file = await request(`/document/file/${documentId}`, oldOperatorSession);
            expect(file.status).toBe(200);
            expect(await file.text()).toBe("documento sintético");
            expect(storage).toHaveBeenCalledTimes(1);
        } finally {
            storage.mockRestore();
        }
        const rejectedStale = await request(targetPath, managerSession, { method: "DELETE", headers: { "If-Match": grant.revision } });
        expect(rejectedStale.status).toBe(409);
        const revoke = { method: "DELETE", headers: { "If-Match": updated.revision } };
        expect((await request(targetPath, managerSession, revoke)).status).toBe(204);
        expect((await request(targetPath, managerSession, revoke)).status).toBe(204);

        const revoked = await request(houseDetails, oldOperatorSession);
        expect(revoked.status).toBe(403);
        expect(await revoked.json()).toMatchObject({ code: "VENUE_ACCESS_REVOKED", venueId: house });
        const privateRoutes = [
            `/venue/trafficCount?venueId=${house}`,
            `/venue/analytics/${house}`,
            `/proposal/private/${proposalId}`,
            `/proposal/list?venueId=${house}`,
            `/dateEvent/list?venueId=${house}`,
            `/document/list?proposalId=${proposalId}`,
            `/document/file/${documentId}`,
            `/payment/list?proposalId=${proposalId}`,
            `/contact/list?venueId=${house}`,
            `/notification/list/${house}`,
            `/goal/list?venueId=${house}`,
            `/emailConfig/list/${house}`,
            `/attachment/list?venueId=${house}`,
            `/expense/list?venueId=${house}`,
        ];
        for (const path of privateRoutes) {
            expect((await request(path, oldOperatorSession)).status, path).toBe(403);
        }
        const publicProposal = await request(`/proposal/byId/${proposalId}`);
        expect(publicProposal.status).toBe(200);
        expect((await publicProposal.json()).data).toMatchObject({ histories: [], payments: [], personList: [] });
        const publicVenue = await request(`/venue/getById?venueId=${house}`);
        expect(publicVenue.status).toBe(200);
        expect((await publicVenue.json()).data).not.toHaveProperty("userVenuePermissions");
        const permitted = await (await request(`/venue/permittedVenueList?organizationId=${organizationId}`, oldOperatorSession)).json();
        expect(permitted.data.venueList.map((venue: { id: string }) => venue.id)).toEqual([otherHouse]);
        expect((await request(`/venue/getById?venueId=${otherHouse}&userId=${operator}`, oldOperatorSession)).status).toBe(200);
        expect(await prisma.userOrganization.findUnique({ where: { id: operatorMembership } })).not.toBeNull();
        expect(await prisma.venueAccessAudit.count({ where: { venueId: house, targetUserId: operator } })).toBe(3);
        const revokedList = await request(`/contact/list?venueId=${house}&type=TEAM_MEMBER`, managerSession);
        expect((await revokedList.json()).data.contactList).toContainEqual(expect.objectContaining({ id: existing.id, accessStatus: "NO_ACCESS" }));
        const restored = await request(scope, managerSession, {
            method: "POST", body: JSON.stringify({ userId: operator, permissions: ["VIEW_VENUE_INFO"] }),
        });
        expect(restored.status).toBe(201);
        expect(await prisma.contact.findUnique({ where: { venueId_linkedUserId: { venueId: house, linkedUserId: operator } } }))
            .toMatchObject({ id: existing.id });
        expect(await prisma.eventServiceScaleContact.findUnique({ where: { id: history.contacts[0].id } }))
            .toMatchObject({ contactId: existing.id });
    });

    it("projeta somente a escala confirmada do solicitante na data certa da Agenda", async () => {
        await prisma.proposal.update({ where: { id: proposalId }, data: { approved: true } });
        const dates = await Promise.all([6, 7].map((day) => prisma.dateEvent.create({
            data: {
                venueId: house, proposalId, type: "EVENT", title: `Compromisso ${day}`,
                startDate: new Date(Date.UTC(2027, 0, day, 15)), endDate: new Date(Date.UTC(2027, 0, day, 18)),
            },
        })));
        const contact = await prisma.contact.create({ data: { venueId: house, name: "Membro da agenda", linkedUserId: manager, type: "TEAM_MEMBER" } });
        const [reception, security, removed, closed] = await Promise.all(
            ["Recepção", "Segurança", "Limpeza", "Fotografia"].map(name => prisma.service.create({ data: { venueId: house, name, price: 10 } })),
        );
        await prisma.proposalService.createMany({ data: [
            { proposalId, serviceId: reception.id, serviceName: "Recepcionista" },
            { proposalId, serviceId: security.id },
            { proposalId, serviceId: closed.id },
        ] });
        await prisma.userVenuePermission.updateMany({
            where: { venueId: house, userOrganizationId: operatorMembership },
            data: { permissions: "VIEW_VENUE_CALENDAR" },
        });

        async function createScale(serviceId: string, dateEventId: string, state: "confirmed" | "draft" | "ended") {
            return prisma.eventServiceScale.create({ data: {
                venueId: house, proposalId, serviceId, dateEventId, cycle: 1,
                activeKey: state === "ended" ? null : `${serviceId}:${dateEventId}`,
                confirmedAt: state === "draft" ? null : new Date(), endedAt: state === "ended" ? new Date() : null,
                contacts: { create: { contactId: contact.id, position: 0 } },
            } });
        }
        const first = dates[0].id;
        const second = dates[1].id;
        const assigned = await createScale(reception.id, second, "confirmed");
        await createScale(reception.id, first, "draft");
        await createScale(security.id, second, "confirmed");
        await createScale(removed.id, second, "confirmed");
        await createScale(closed.id, second, "ended");

        const detailed = `/dateEvent/list?venueId=${house}&includeDetails=true`;
        async function assignments(actor: string, path = detailed) {
            const response = await request(path, token(actor));
            expect(response.status).toBe(200);
            expect(response.headers.get("cache-control")).toBe("private, no-store");
            const rows = (await response.json()).data.dateEventList;
            return rows.map((row: { id: string; myConfirmedServices: unknown }) => [row.id, row.myConfirmedServices]);
        }
        expect((await request(detailed)).status).toBe(401);
        expect((await request(detailed, token(outsider))).status).toBe(403);
        expect((await request(detailed.replace(house, otherHouse), token(manager))).status).toBe(403);
        expect(await assignments(manager)).toEqual([
            [first, []], [second, [{ serviceId: reception.id, name: "Recepcionista" }, { serviceId: security.id, name: "Segurança" }]],
        ]);
        expect(await assignments(operator)).toEqual([[first, []], [second, []]]);
        expect(await assignments(operator, `${detailed}&userId=${manager}`)).toEqual([[first, []], [second, []]]);
        const summary = await request(`/dateEvent/list?venueId=${house}`, token(manager));
        expect((await summary.json()).data.dateEventList[0]).not.toHaveProperty("myConfirmedServices");

        await prisma.eventServiceScale.update({ where: { id: assigned.id }, data: { confirmedAt: null } });
        expect(await assignments(manager)).toEqual([[first, []], [second, [{ serviceId: security.id, name: "Segurança" }]]]);
        await prisma.eventServiceScale.update({ where: { id: assigned.id }, data: { confirmedAt: new Date() } });
        expect((await assignments(manager))[1][1]).toEqual([
            { serviceId: reception.id, name: "Recepcionista" }, { serviceId: security.id, name: "Segurança" },
        ]);
        await prisma.proposal.update({ where: { id: proposalId }, data: { approved: false } });
        expect(await assignments(manager)).toEqual([[first, []], [second, []]]);
    });

    it("guarda a administração de acessos e preserva o último gestor", async () => {
        const path = `/userVenuePermission/delete/${managerAccessId}`;
        expect((await request(path, token(manager), { method: "DELETE" })).status).toBe(403);
        const last = await request(path, token(admin), { method: "DELETE" });
        expect(last.status).toBe(409);
        expect(await last.json()).toMatchObject({ code: "VENUE_LAST_MANAGER" });
        expect(await prisma.userVenuePermission.findUnique({ where: { id: managerAccessId } })).not.toBeNull();
    });

    it("migra a amostra de nove acessos e três membros para doze membros, sem duplicar na reexecução", async () => {
        const sample = await createHouse("amostra-equipe", organizationId);
        for (let index = 0; index < 9; index++) {
            const userId = await createUser(`amostra-${index}`);
            const membership = await prisma.userOrganization.create({ data: { userId, organizationId } });
            await prisma.userVenuePermission.create({
                data: { userOrganizationId: membership.id, venueId: sample, permissions: index === 0
                    ? `${MANAGE_VENUE_ACCESS},VIEW_VENUE_CONTACTS` : "VIEW_VENUE_INFO" },
            });
        }
        await prisma.contact.createMany({ data: ["Arlete", "Lucas", "Matheus"].map((name) => ({ name, venueId: sample, type: "TEAM_MEMBER" })) });
        const original = await previewTeamBackfill(prisma, sample);
        expect(original.totals).toEqual({ accounts: 9, team: 3, withoutTeam: 9, withoutAccess: 3 });
        const plan = {
            venueId: sample,
            decisions: original.pending.map(({ userId, accessId, revision }) => ({
                userId, accessId, revision, team: { mode: "create" as const },
            })),
        };
        expect((await applyTeamBackfill(prisma, plan)).map((item) => item.status)).toEqual(Array(9).fill("applied"));
        expect((await applyTeamBackfill(prisma, plan)).map((item) => item.status)).toEqual(Array(9).fill("already-applied"));
        const after = await previewTeamBackfill(prisma, sample);
        expect(after.totals).toEqual({ accounts: 9, team: 12, withoutTeam: 0, withoutAccess: 3 });
        expect(after.team.filter((item) => item.linkedUserId === null)).toEqual(original.team);
        const managerId = userIds[userIds.length - 9];
        const response = await request(`/contact/list?venueId=${sample}&type=TEAM_MEMBER`, token(managerId));
        expect(response.status).toBe(200);
        const listed = (await response.json()).data.contactList;
        expect(listed.map((item: { accessStatus: string }) => item.accessStatus).sort())
            .toEqual(["ADMIN", ...Array(3).fill("NO_ACCESS"), ...Array(8).fill("USER")]);
    });

    it("reverte o acesso, o membro e a auditoria se a transação falha após conceder", async () => {
        const userId = await createUser("rollback");
        const membership = await prisma.userOrganization.create({ data: { userId, organizationId } });
        await expect(prisma.$transaction(async (tx) => {
            await changeVenueAccessInTransaction(tx, {
                venueId: house, userId, actor: admin, mode: "organization", team: { mode: "create" },
                change: { action: "grant", permissions: ["VIEW_VENUE_INFO"] },
            });
            throw new Error("falha da fixture");
        })).rejects.toThrow("falha da fixture");
        expect(await prisma.userVenuePermission.count({ where: { userOrganizationId: membership.id, venueId: house } })).toBe(0);
        expect(await prisma.contact.count({ where: { venueId: house, linkedUserId: userId } })).toBe(0);
        expect(await prisma.venueAccessAudit.count({ where: { venueId: house, targetUserId: userId } })).toBe(0);
    });

    it("serializa duas revogações administrativas e mantém um gestor", async () => {
        const session = token(admin);
        const grant = await request("/userVenuePermission/create", session, {
            method: "POST",
            body: JSON.stringify({ venueId: house, organizationId, userId: secondManager, permissions: [MANAGE_VENUE_ACCESS], team: { mode: "create" } }),
        });
        expect(grant.status).toBe(201);
        const active = await grant.json();
        const outcomes = await Promise.all([managerAccessId, active.data.id].map((id) =>
            request(`/userVenuePermission/delete/${id}`, session, { method: "DELETE" }),
        ));
        expect(outcomes.map((response) => response.status).sort()).toEqual([200, 409]);
        const remaining = await prisma.userVenuePermission.findMany({ where: { venueId: house } });
        expect(remaining.filter((row) => row.permissions.split(",").includes(MANAGE_VENUE_ACCESS))).toHaveLength(1);
    });
});
