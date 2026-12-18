import { createHash } from "crypto";
import { Prisma, PrismaClient, Proposal } from "@prisma/client";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { partnerWritesEnabled } from "../../functions/partner-activation";
import { PartnerLinkError, assertNoClientPii, linkTreeCodePattern, partnerCodeDigest } from "../../functions/partner-link";
import { LinkTreeReferralUnavailable } from "../../errors/errors-type/link-tree-referral-unavailable";
import { CreateProposalInDbParams, ProposalAttributionInput } from "../../repositories/interface/proposal-repository-interface";
import { recordSellerNotice } from "../sellers/seller-notice";

const replayed = new WeakSet<object>();

export interface ProposalOrigin {
    referralCode?: string;
    linkTreeReferralCode?: string;
    keyHash: Buffer;
    requestHash: Buffer;
}

export interface PartnerSnapshot {
    partnershipId: string;
    rateBps: number;
    rateVersion: number;
    partnerLabel: string;
    sellerIncentives?: true;
}

type AttributionDb = PrismaClient | Prisma.TransactionClient;

export function isAttributionReplay(proposal: object): boolean {
    return replayed.has(proposal);
}

export function markReplay<T extends object>(proposal: T): T {
    replayed.add(proposal);
    return proposal;
}

export function lockReferralOrigin<T extends { referralCode?: string; linkTreeReferralCode?: string; trafficSource: string }>(params: T): T {
    if (!clean(params.referralCode) && !params.linkTreeReferralCode) return params;
    params.trafficSource = "SELLER";
    return params;
}

export function prepareAttribution(params: { referralCode?: string; linkTreeReferralCode?: string; submissionKey?: string }): void {
    if (params.linkTreeReferralCode && params.referralCode !== undefined) {
        throw new HttpBadRequestError("Use apenas um código de indicação.");
    }
    if (!params.linkTreeReferralCode && !partnerWritesEnabled()) return;
    const code = clean(params.referralCode);
    const key = clean(params.submissionKey);
    if ((code || params.linkTreeReferralCode) && !key) throw new HttpBadRequestError("Informe a chave de envio.");
    if (!key) return;
    Object.assign(params, { attributionRequestHash: requestDigest(params) });
}

export async function attributionWanted(
    db: AttributionDb,
    venueId: string,
    origin: ProposalOrigin,
): Promise<boolean> {
    if (origin.linkTreeReferralCode || partnerWritesEnabled()) return true;
    if (!origin.referralCode) return false;
    return (await resolvePartnerSnapshot(db, venueId, origin.referralCode)) !== null;
}

export function readOrigin(params: ProposalAttributionInput): ProposalOrigin | null {
    const code = clean(params.referralCode);
    const key = clean(params.submissionKey);
    if (params.linkTreeReferralCode && params.referralCode !== undefined) {
        throw new HttpBadRequestError("Use apenas um código de indicação.");
    }
    if ((code || params.linkTreeReferralCode) && !key) throw new HttpBadRequestError("Informe a chave de envio.");
    if (!key) return null;
    const stamped = params.attributionRequestHash;
    return {
        referralCode: code,
        linkTreeReferralCode: params.linkTreeReferralCode,
        keyHash: createHash("sha256").update(key, "utf8").digest(),
        requestHash: Buffer.isBuffer(stamped) ? stamped : requestDigest(params),
    };
}

export function commercialParams(params: CreateProposalInDbParams): CreateProposalInDbParams {
    const copy: CreateProposalInDbParams = { ...params };
    delete copy.referralCode;
    delete copy.linkTreeReferralCode;
    delete copy.submissionKey;
    delete copy.attributionRequestHash;
    return copy;
}

export async function loadReplay(
    db: AttributionDb,
    venueId: string,
    origin: ProposalOrigin,
): Promise<{ kind: "miss" } | { kind: "hit"; proposal: Proposal }> {
    const existing = await db.partnerSubmission.findFirst({
        where: { venueId, keyHash: origin.keyHash },
    });
    if (!existing) return { kind: "miss" };
    if (!sameBytes(existing.requestHash, origin.requestHash)) {
        throw new HttpConflictError("Conteudo divergente");
    }
    const proposal = await db.proposal.findUnique({ where: { id: existing.proposalId } });
    if (!proposal) throw new HttpConflictError("Conteudo divergente");
    return { kind: "hit", proposal: markReplay(proposal) };
}

export async function saveSnapshot(
    db: AttributionDb,
    venueId: string,
    proposalId: string,
    origin: ProposalOrigin,
    attributedAt: Date,
    linkTreeSnapshot?: PartnerSnapshot,
): Promise<void> {
    const snapshot = linkTreeSnapshot ?? (origin.referralCode
        ? await resolvePartnerSnapshot(db, venueId, origin.referralCode)
        : null);
    if (snapshot) {
        const referral = await db.referral.create({
            data: {
                venueId,
                partnershipId: snapshot.partnershipId,
                proposalId,
                rateBps: snapshot.rateBps,
                rateVersion: snapshot.rateVersion,
                partnerLabel: snapshot.partnerLabel,
                attributedAt,
                ...(snapshot.sellerIncentives && { sellerIncentives: true }),
            },
            select: { id: true },
        });
        await recordSellerNotice(db, {
            partnershipId: snapshot.partnershipId,
            venueId,
            kind: "REFERRAL",
            sourceKey: `referral:${referral.id}`,
        });
    }
    const response = { attributed: Boolean(snapshot) };
    assertNoClientPii(response);
    await db.partnerSubmission.create({
        data: {
            venueId,
            proposalId,
            keyHash: origin.keyHash,
            requestHash: origin.requestHash,
            outcome: "CREATED",
            response,
        },
    });
}

export async function resolvePartnerSnapshot(
    db: AttributionDb,
    venueId: string,
    referralCode: string,
): Promise<PartnerSnapshot | null> {
    let digest: Buffer;
    try {
        digest = partnerCodeDigest(referralCode);
    } catch (error) {
        if (error instanceof PartnerLinkError) return null;
        throw error;
    }
    const row = await db.partnership.findUnique({
        where: { publicDigest: digest },
        include: { contact: { select: { name: true, type: true, venueId: true } } },
    });
    if (!row || (!row.sellerManaged && !partnerWritesEnabled())) return null;
    return sellerReferralSnapshot(row, venueId);
}

export async function sellerLinkTreeEnabled(db: AttributionDb, venueId: string, lock = false): Promise<boolean> {
    if (lock) {
        const rows = await db.$queryRaw<{ venueId: string }[]>`
            SELECT venueId FROM venue_seller_recruitment
            WHERE venueId = ${venueId} AND linkTreeEnabled = TRUE
            LOCK IN SHARE MODE
        `;
        return rows.length > 0;
    }
    const preferences = await db.venueSellerRecruitment.findUnique({
        where: { venueId }, select: { linkTreeEnabled: true },
    });
    return preferences?.linkTreeEnabled === true;
}

export async function resolveLinkTreeSnapshot(
    db: AttributionDb, venueId: string, code: string, lock = false,
): Promise<PartnerSnapshot | null> {
    if (!linkTreeCodePattern.test(code) || !await sellerLinkTreeEnabled(db, venueId, lock)) return null;
    const digest = partnerCodeDigest(code);
    if (lock) {
        const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM partnership WHERE linkTreeDigest = ${digest} AND venueId = ${venueId} FOR UPDATE`;
        if (!rows.length) return null;
    }
    const row = await db.partnership.findUnique({
        where: { linkTreeDigest: digest },
        include: { contact: { select: { name: true, type: true, venueId: true } } },
    });
    return row?.sellerManaged && !row.revokedAt ? sellerReferralSnapshot(row, venueId) : null;
}

export async function requireLinkTreeSnapshot(db: AttributionDb, venueId: string, code: string): Promise<PartnerSnapshot> {
    const snapshot = await resolveLinkTreeSnapshot(db, venueId, code, true);
    if (!snapshot) throw new LinkTreeReferralUnavailable();
    return snapshot;
}

type ReferralSeller = Pick<Prisma.PartnershipGetPayload<{
    include: { contact: { select: { name: true; type: true; venueId: true } } };
}>, "id" | "venueId" | "enabled" | "rateBps" | "sellerManaged" | "sellerName" | "version" | "contact" | "contactId">;

export function sellerReferralSnapshot(row: ReferralSeller, venueId: string): PartnerSnapshot | null {
    if (row.venueId !== venueId || !row.enabled || row.rateBps == null) return null;
    if (row.contact && (row.contact.venueId !== venueId || row.contact.type !== "SUPPLIER")) return null;
    if (row.contactId != null && !row.contact) return null;
    const partnerLabel = (row.sellerName ?? row.contact?.name ?? "").trim().slice(0, 120);
    if (!partnerLabel) return null;
    return {
        partnershipId: row.id,
        rateBps: row.rateBps,
        rateVersion: row.version,
        partnerLabel,
        ...(row.sellerManaged && { sellerIncentives: true }),
    };
}

export function attributionReplayResponse(proposal: Proposal) {
    return { success: true, message: "Orçamento criado com sucesso", data: proposal, count: 1, type: "Proposal" };
}

function clean(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const text = value.trim();
    return text ? text : undefined;
}

function requestDigest(params: object): Buffer {
    return createHash("sha256").update(JSON.stringify(stable(params)), "utf8").digest();
}

function stable(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stable);
    if (!value || typeof value !== "object" || Buffer.isBuffer(value) || value instanceof Date) return value;
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
        if (key === "submissionKey" || key === "attributionRequestHash") continue;
        if (source[key] === undefined) continue;
        out[key] = stable(source[key]);
    }
    return out;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
    return Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0;
}
