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
            data: { userOrganizationId: managerLink.id, venueId: house, permissions: `${MANAGE_VENUE_ACCESS},VIEW_VENUE_INFO,VIEW_VENUE_CALENDAR,VIEW_PROPOSAL_DOCUMENTS` },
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
        expect(candidates.users).toEqual([{ userId: operator, name: "operador" }]);
        const forbiddenTarget = await request(scope, managerSession, {
            method: "POST", body: JSON.stringify({ userId: outsider, permissions: ["VIEW_VENUE_INFO"] }),
        });
        expect(forbiddenTarget.status).toBe(404);
        const created = await request(scope, managerSession, {
            method: "POST", body: JSON.stringify({ userId: operator, permissions: ["VIEW_VENUE_INFO"] }),
        });
        expect(created.status).toBe(201);
        const grant = await created.json();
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
    });

    it("guarda a administração de acessos e preserva o último gestor", async () => {
        const path = `/userVenuePermission/delete/${managerAccessId}`;
        expect((await request(path, token(manager), { method: "DELETE" })).status).toBe(403);
        const last = await request(path, token(admin), { method: "DELETE" });
        expect(last.status).toBe(409);
        expect(await last.json()).toMatchObject({ code: "VENUE_LAST_MANAGER" });
        expect(await prisma.userVenuePermission.findUnique({ where: { id: managerAccessId } })).not.toBeNull();
    });

    it("serializa duas revogações administrativas e mantém um gestor", async () => {
        const session = token(admin);
        const grant = await request("/userVenuePermission/create", session, {
            method: "POST",
            body: JSON.stringify({ venueId: house, organizationId, userId: secondManager, permissions: [MANAGE_VENUE_ACCESS] }),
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
