import { Prisma, PrismaClient, SellerApplicationActor, SellerApplicationStatus } from "@prisma/client";
import { partnerPublicCode, partnerTokenDigest, partnerDigestEquals } from "../../functions/partner-credential";
import { partnerCodeDigest } from "../../functions/partner-link";
import { datedMarketCursor, encodeMarketCursor, marketConflict } from "./seller-discovery";
import { SellerMarketError, sellerResourceMissing } from "./seller-account";
import { firstSellerActivation } from "./seller-activation";

export const SELLER_BASIS = "RENTAL_EXTRAS_NET_V1";
export type ApplicationActor = { kind: "SELLER"; id: string } | { kind: "VENUE"; id: string; venueId: string };
export type ApplicationAction = "accept" | "counter" | "decline" | "withdraw";
export type Reactivation = { partnershipId: string; version: number };
export type InitialOffer = { venueId: string; sellerAccountId: string; rateBps: number; reactivation?: Reactivation };
export type Reply = {
    applicationId: string; action: ApplicationAction; expectedVersion: number; offerRevision: number;
    rateBps?: number; reactivation?: Reactivation;
};
type Tx = Prisma.TransactionClient;
const marketTransaction = { maxWait: 10_000, timeout: 20_000 };
type CommandResult = { applicationId: string; venueId: string; status: SellerApplicationStatus; version: number; offerRevision: number };
type Scope = { venueId: string } | { sellerAccountId: string };

export function applicationScope(actor: ApplicationActor): Scope {
    return actor.kind === "VENUE" ? { venueId: actor.venueId } : { sellerAccountId: actor.id };
}
const opposite = (side: SellerApplicationActor) => side === "SELLER" ? "VENUE" as const : "SELLER" as const;

export function applicationActions(application: { status: SellerApplicationStatus; initiatorKind: SellerApplicationActor; awaitingActorKind: SellerApplicationActor | null }, actor: SellerApplicationActor): ApplicationAction[] {
    if (application.status !== "PENDING_RESPONSE" && application.status !== "COUNTERED") return [];
    const actions: ApplicationAction[] = [];
    if (actor === application.awaitingActorKind) {
        actions.push("accept", "decline");
        if (application.status === "PENDING_RESPONSE") actions.push("counter");
    }
    if (actor === application.initiatorKind) actions.push("withdraw");
    return actions;
}

export function nextApplicationTurn(application: Parameters<typeof applicationActions>[0], actor: SellerApplicationActor, action: ApplicationAction) {
    if (!applicationActions(application, actor).includes(action)) throw marketConflict("Esta ação não está disponível para a proposta atual.", "INVALID_TURN");
    if (action === "counter") return { status: "COUNTERED" as const, awaitingActorKind: opposite(actor), terminal: false };
    const terminalStatus = { accept: "ACCEPTED", decline: "DECLINED", withdraw: "WITHDRAWN" } as const;
    return { status: terminalStatus[action], awaitingActorKind: null, terminal: true };
}

function idempotency(actor: ApplicationActor, target: string, key: string, payload: unknown) {
    return {
        operationScope: partnerTokenDigest(JSON.stringify([actor, target])).toString("hex"),
        keyHash: partnerTokenDigest(key),
        requestHash: partnerTokenDigest(JSON.stringify(payload)),
    };
}
type Idempotency = ReturnType<typeof idempotency>;

async function replay(db: Tx, key: Idempotency): Promise<CommandResult | null> {
    const result = await db.sellerApplicationEvent.findUnique({
        where: { operationScope_keyHash: { operationScope: key.operationScope, keyHash: key.keyHash } },
        select: { requestHash: true, result: true },
    });
    if (!result) return null;
    if (!partnerDigestEquals(result.requestHash, key.requestHash)) throw marketConflict("A chave de envio foi usada para outros termos.", "IDEMPOTENCY_CONFLICT");
    return result.result as CommandResult;
}

async function recordApplicationEvent(tx: Tx, actor: ApplicationActor, application: { id: string; venueId: string; sellerAccountId: string }, result: CommandResult, key: Idempotency, kind: string) {
    const event = await tx.sellerApplicationEvent.create({ data: {
        ...key, applicationId: application.id, venueId: application.venueId, version: result.version,
        actorKind: actor.kind, actorId: actor.id, kind, offerRevision: result.offerRevision, result,
    } });
    const audiences = kind === "ACCEPTED" ? ["SELLER", "VENUE"] as const : [opposite(actor.kind)];
    await tx.sellerApplicationNotice.createMany({ data: audiences.map((audience) => ({
        eventId: event.id, applicationId: application.id, audience, kind,
        venueId: audience === "VENUE" ? application.venueId : null,
        sellerAccountId: audience === "SELLER" ? application.sellerAccountId : null,
    })) });
}

function commandResult(row: { id: string; venueId: string; status: SellerApplicationStatus; version: number; currentRevision: number }): CommandResult {
    return { applicationId: row.id, venueId: row.venueId, status: row.status, version: row.version, offerRevision: row.currentRevision };
}

function isCollision(error: unknown) {
    return error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034");
}

async function checkTarget(tx: Tx, actor: ApplicationActor, input: InitialOffer) {
    if (actor.kind === "SELLER") {
        const [target] = await tx.$queryRaw<Array<{ acceptingApplications: number }>>`SELECT acceptingApplications FROM venue_seller_recruitment WHERE venueId = ${input.venueId} FOR UPDATE`;
        if (!target?.acceptingApplications) throw marketConflict("Este espaço não está recebendo propostas.", "DISCOVERY_CLOSED");
    } else {
        const [target] = await tx.$queryRaw<Array<{ discoverable: number }>>`SELECT discoverable FROM seller_discovery_profile WHERE sellerAccountId = ${input.sellerAccountId} FOR UPDATE`;
        if (!target?.discoverable) throw marketConflict("Este vendedor não está recebendo propostas.", "DISCOVERY_CLOSED");
    }
}

function checkedRate(rate: number | undefined) {
    if (rate === undefined || !Number.isInteger(rate) || rate < 0 || rate > 10000) {
        throw new SellerMarketError(422, "RATE_RANGE", "A comissão deve ficar entre 0% e 100%.");
    }
    return rate;
}

function reactivationTerms(actor: ApplicationActor, value?: Reactivation) {
    if (!value || actor.kind !== "VENUE") return {};
    return { reactivationPartnershipId: value.partnershipId, reactivationVersion: value.version };
}

export async function createSellerApplication(db: PrismaClient, actor: ApplicationActor, input: InitialOffer, key: string) {
    if (actor.kind === "VENUE" ? actor.venueId !== input.venueId : actor.id !== input.sellerAccountId) throw sellerResourceMissing();
    const rateBps = checkedRate(input.rateBps);
    const scope = idempotency(actor, `open:${actor.kind === "VENUE" ? input.sellerAccountId : input.venueId}`, key, input);
    const openKey = partnerTokenDigest(JSON.stringify([input.venueId, input.sellerAccountId]));
    const duplicate = async () => {
        const current = await db.sellerApplication.findUnique({ where: { openKey }, select: { id: true } });
        if (!current) throw marketConflict();
        throw new SellerApplicationConflict(current.id);
    };
    try {
        return await db.$transaction(async (tx) => {
            await lockSellerAccount(tx, input.sellerAccountId);
            const prior = await replay(tx, scope);
            if (prior) return prior;
            await checkTarget(tx, actor, input);
            const partnership = await tx.partnership.findUnique({
                where: { venueId_sellerAccountId: { venueId: input.venueId, sellerAccountId: input.sellerAccountId } },
                select: { enabled: true },
            });
            if (partnership?.enabled) throw marketConflict("Este vínculo já está ativo.", "ACTIVE_PARTNERSHIP");
            const row = await tx.sellerApplication.create({ data: {
                venueId: input.venueId, sellerAccountId: input.sellerAccountId, openKey, version: 1, currentRevision: 1,
                status: "PENDING_RESPONSE", initiatorKind: actor.kind, awaitingActorKind: opposite(actor.kind),
                offers: { create: { revision: 1, rateBps, basisPolicy: SELLER_BASIS, actorKind: actor.kind, actorId: actor.id, ...reactivationTerms(actor, input.reactivation) } },
            } });
            const result = commandResult(row);
            await recordApplicationEvent(tx, actor, row, result, scope, "SUBMITTED");
            return result;
        }, marketTransaction);
    } catch (error) {
        if (!isCollision(error)) throw error;
        return await replay(db, scope) ?? await duplicate();
    }
}

export class SellerApplicationConflict extends SellerMarketError {
    constructor(readonly applicationId: string) {
        super(409, "OPEN_APPLICATION", "Já existe uma negociação aberta entre vocês.");
    }
}

async function eligibleReactivation(tx: Tx, partnership: { id: string; revokedAt: Date | null }) {
    if (!partnership.revokedAt) return true;
    const audit = await tx.partnerAudit.findFirst({
        where: { partnershipId: partnership.id, createdAt: { gte: partnership.revokedAt },
            OR: [{ action: "UPDATE_SELLER" }, { action: { contains: "REVOK" } }] },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { action: true },
    });
    return audit?.action === "UPDATE_SELLER";
}

async function lockSellerAccount(tx: Tx, id: string) {
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM seller_account WHERE id = ${id} AND suspendedAt IS NULL FOR UPDATE`;
    if (!account) throw sellerResourceMissing();
}

async function activateApplication(
    tx: Tx, actor: ApplicationActor, row: { id: string; venueId: string; sellerAccountId: string },
    offer: { rateBps: number; reactivationPartnershipId: string | null; reactivationVersion: number | null },
    acceptedReactivation?: Reactivation,
) {
    await tx.$queryRaw`SELECT id FROM venue WHERE id = ${row.venueId} FOR UPDATE`;
    const account = await tx.sellerAccount.findUnique({ where: { id: row.sellerAccountId } });
    if (!account || account.suspendedAt) throw sellerResourceMissing();
    if (!account.displayName || account.email.length > 120) {
        throw new SellerMarketError(422, "SELLER_DETAILS_REQUIRED", "O vendedor precisa de nome e e-mail compatível para vincular o espaço.");
    }
    const googleId = account.googleSubject.toString("utf8");
    const owned = await tx.partnership.findUnique({ where: { venueId_sellerAccountId: { venueId: row.venueId, sellerAccountId: account.id } } });
    const other = await tx.partnership.findFirst({ where: { venueId: row.venueId, sellerManaged: true,
        ...(owned ? { id: { not: owned.id } } : {}),
        OR: [{ sellerGoogleId: googleId }, { sellerAccountId: null, sellerEmail: account.email }],
    }, select: { id: true } });
    if (other || (owned && !owned.sellerManaged)) throw marketConflict("Concilie o cadastro comercial existente antes do aceite.", "SELLER_MATCH_CONFLICT");

    let partnershipId: string;
    const now = new Date();
    if (owned) {
        if (owned.enabled) throw marketConflict("Este vínculo já está ativo.", "ACTIVE_PARTNERSHIP");
        const confirmation = actor.kind === "VENUE" ? acceptedReactivation : {
            partnershipId: offer.reactivationPartnershipId, version: offer.reactivationVersion,
        };
        if (confirmation?.partnershipId !== owned.id || confirmation.version !== owned.version || !await eligibleReactivation(tx, owned)) {
            throw marketConflict("Este vínculo inativo exige confirmação da casa e revisão do cadastro.", "REACTIVATION_REQUIRED");
        }
        const sellerActivatedAt = owned.sellerActivatedAt ?? await firstSellerActivation(tx, row.venueId, owned.id, now);
        const result = await tx.partnership.updateMany({
            where: { id: owned.id, version: owned.version, enabled: false },
            data: { enabled: true, rateBps: offer.rateBps, revokedAt: null, secretHash: null, version: { increment: 1 }, sellerActivatedAt },
        });
        if (!result.count) throw marketConflict();
        partnershipId = owned.id;
    } else {
        const publicCode = partnerPublicCode();
        const created = await tx.partnership.create({ data: {
            venueId: row.venueId, sellerAccountId: account.id, sellerGoogleId: googleId,
            sellerManaged: true, sellerName: account.displayName, sellerEmail: account.email,
            publicCode, publicDigest: partnerCodeDigest(publicCode), enabled: true, rateBps: offer.rateBps, version: 1, sellerActivatedAt: now,
        }, select: { id: true } });
        partnershipId = created.id;
    }
    await tx.partnerAudit.create({ data: {
        venueId: row.venueId, partnershipId, action: "SELLER_APPLICATION_ACCEPTED",
        actorId: actor.id, systemOrigin: false, after: {
            applicationId: row.id, rateBps: offer.rateBps, basisPolicy: SELLER_BASIS, createdPartnership: !owned,
        },
    } });
    return partnershipId;
}

export async function replySellerApplication(db: PrismaClient, actor: ApplicationActor, input: Reply, key: string) {
    const scope = idempotency(actor, `reply:${input.applicationId}`, key, input);
    try {
        return await db.$transaction(async (tx) => {
            const row = await tx.sellerApplication.findFirst({ where: { id: input.applicationId, ...applicationScope(actor) } });
            if (!row) throw sellerResourceMissing();
            if (input.action === "accept") await lockSellerAccount(tx, row.sellerAccountId);
            const prior = await replay(tx, scope);
            if (prior) return prior;
            if (row.version !== input.expectedVersion || row.currentRevision !== input.offerRevision) throw marketConflict();
            const next = nextApplicationTurn(row, actor.kind, input.action);
            const offer = await tx.sellerApplicationOffer.findUniqueOrThrow({
                where: { applicationId_revision: { applicationId: row.id, revision: row.currentRevision } },
            });
            const rateBps = input.action === "counter" ? checkedRate(input.rateBps) : offer.rateBps;
            if (input.action === "counter" && rateBps === offer.rateBps) {
                throw new SellerMarketError(422, "SAME_RATE", "Informe uma taxa diferente para contrapropor.");
            }
            const revision = row.currentRevision + (input.action === "counter" ? 1 : 0);
            const updated = await tx.sellerApplication.updateMany({
                where: { id: row.id, version: row.version, status: row.status, awaitingActorKind: row.awaitingActorKind },
                data: { status: next.status, awaitingActorKind: next.awaitingActorKind,
                    version: { increment: 1 }, currentRevision: revision,
                    ...(next.terminal ? { closedAt: new Date(), openKey: null } : {}),
                },
            });
            if (!updated.count) throw marketConflict();
            if (input.action === "counter") {
                await tx.sellerApplicationOffer.create({ data: {
                    applicationId: row.id, revision, rateBps, basisPolicy: offer.basisPolicy, actorKind: actor.kind, actorId: actor.id,
                    ...reactivationTerms(actor, input.reactivation),
                } });
            }
            if (input.action === "accept") {
                const linkedPartnershipId = await activateApplication(tx, actor, row, offer, input.reactivation);
                await tx.sellerApplication.update({
                    where: { id: row.id }, data: { linkedPartnershipId, acceptedRevision: revision },
                });
            }
            const result = commandResult({ ...row, version: row.version + 1, currentRevision: revision, status: next.status });
            await recordApplicationEvent(tx, actor, row, result, scope, next.status);
            return result;
        }, marketTransaction);
    } catch (error) {
        if (!isCollision(error)) throw error;
        const prior = await replay(db, scope);
        if (prior) return prior;
        throw marketConflict();
    }
}

type ApplicationWithOffers = Prisma.SellerApplicationGetPayload<{ include: { offers: true } }>;
async function applicationViews(db: PrismaClient, rows: ApplicationWithOffers[], actor: ApplicationActor) {
    const [venues, sellers] = await Promise.all([
        db.venue.findMany({ where: { id: { in: rows.map((row) => row.venueId) } }, select: { id: true, name: true } }),
        db.sellerAccount.findMany({ where: { id: { in: rows.map((row) => row.sellerAccountId) } }, select: { id: true, displayName: true } }),
    ]);
    const venueNames = new Map(venues.map((venue) => [venue.id, venue.name]));
    const sellerNames = new Map(sellers.map((seller) => [seller.id, seller.displayName]));
    return rows.map((row) => ({
        ...commandResult(row), updatedAt: row.updatedAt, initiatorKind: row.initiatorKind, awaitingActorKind: row.awaitingActorKind,
        venueName: venueNames.get(row.venueId) ?? "Espaço",
        sellerName: sellerNames.get(row.sellerAccountId) ?? "Vendedor",
        offers: row.offers.map(({ revision, rateBps, basisPolicy, actorKind, createdAt }) => ({ revision, rateBps, basisPolicy, actorKind, createdAt })),
        actions: applicationActions(row, actor.kind),
    }));
}

export function countPendingSellerApplications(db: PrismaClient, actor: ApplicationActor) {
    return db.sellerApplication.count({
        where: {
            ...applicationScope(actor),
            awaitingActorKind: actor.kind,
            status: { in: ["PENDING_RESPONSE", "COUNTERED"] },
        },
    });
}

export async function listSellerApplications(db: PrismaClient, actor: ApplicationActor, input: { status?: SellerApplicationStatus; limit: number; cursor?: string }) {
    const cursor = datedMarketCursor(input.cursor);
    const rows = await db.sellerApplication.findMany({
        where: { ...applicationScope(actor), status: input.status, OR: cursor ? [
            { updatedAt: { lt: cursor.updatedAt } }, { updatedAt: cursor.updatedAt, id: { lt: cursor.id } },
        ] : undefined },
        take: input.limit + 1, orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        include: { offers: { orderBy: { revision: "desc" }, take: 1 } },
    });
    const items = await applicationViews(db, rows.slice(0, input.limit), actor);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > input.limit && last ? encodeMarketCursor(last.updatedAt.toISOString(), last.applicationId) : null };
}

export async function sellerApplicationDetail(db: PrismaClient, actor: ApplicationActor, id: string) {
    const row = await db.sellerApplication.findFirst({
        where: { id, ...applicationScope(actor) }, include: { offers: { orderBy: { revision: "asc" } } },
    });
    if (!row) throw sellerResourceMissing();
    const [view] = await applicationViews(db, [row], actor);
    if (actor.kind !== "VENUE") return view;
    return { ...view, reactivation: await sellerReactivationCandidate(db, row.venueId, row.sellerAccountId) };
}

export async function sellerReactivationCandidate(db: PrismaClient, venueId: string, sellerAccountId: string) {
    const partnership = await db.partnership.findUnique({
        where: { venueId_sellerAccountId: { venueId, sellerAccountId } },
        select: { id: true, version: true, sellerManaged: true, enabled: true, revokedAt: true },
    });
    return partnership && partnership.sellerManaged && !partnership.enabled && await eligibleReactivation(db, partnership)
        ? { partnershipId: partnership.id, version: partnership.version } : null;
}

function noticeScope(actor: ApplicationActor): Prisma.SellerApplicationNoticeWhereInput {
    return { audience: actor.kind, ...applicationScope(actor) };
}
function unreadScope(actor: ApplicationActor): Prisma.SellerApplicationNoticeWhereInput {
    return actor.kind === "SELLER" ? { sellerReadAt: null } : { reads: { none: { userId: actor.id } } };
}
export async function listApplicationNotices(db: PrismaClient, actor: ApplicationActor, input: { read?: "read" | "unread"; limit: number; cursor?: string }) {
    const cursor = datedMarketCursor(input.cursor);
    const scope = noticeScope(actor);
    const unread = unreadScope(actor);
    const [rows, unreadCount] = await Promise.all([
        db.sellerApplicationNotice.findMany({
            where: { ...scope, AND: input.read === "unread" ? [unread] : input.read === "read" ? [{ NOT: unread }] : [],
                OR: cursor ? [{ createdAt: { lt: cursor.updatedAt } }, { createdAt: cursor.updatedAt, id: { lt: cursor.id } }] : undefined,
            },
            select: { id: true, applicationId: true, kind: true, createdAt: true, sellerReadAt: true,
                reads: { where: { userId: actor.id }, select: { readAt: true }, take: 1 } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: input.limit + 1,
        }),
        db.sellerApplicationNotice.count({ where: { ...scope, ...unread } }),
    ]);
    const items = rows.slice(0, input.limit).map(({ reads, sellerReadAt, ...item }) => ({
        ...item, read: actor.kind === "SELLER" ? Boolean(sellerReadAt) : reads.length > 0,
    }));
    const last = items[items.length - 1];
    return { items, unreadCount, nextCursor: rows.length > input.limit && last ? encodeMarketCursor(last.createdAt.toISOString(), last.id) : null };
}

export async function readApplicationNotices(db: PrismaClient, actor: ApplicationActor, ids: string[]) {
    const where = { ...noticeScope(actor), id: { in: ids } };
    if (actor.kind === "SELLER") {
        await db.sellerApplicationNotice.updateMany({ where: { ...where, sellerReadAt: null }, data: { sellerReadAt: new Date() } });
    } else {
        const rows = await db.sellerApplicationNotice.findMany({ where, select: { id: true } });
        if (rows.length) await db.sellerApplicationNoticeRead.createMany({
            data: rows.map(({ id }) => ({ noticeId: id, userId: actor.id })), skipDuplicates: true,
        });
    }
}
