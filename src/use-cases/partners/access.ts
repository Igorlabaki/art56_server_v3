import { PartnerLinkError, partnerCodeDigest } from "../../functions/partner-link";
import {
    PARTNER_LINK_TTL_MS,
    PARTNER_SESSION_TTL_MS,
    PartnerAccessError,
    assertPartnerRate,
    partnerPublicCode,
    partnerSecret,
    partnerTokenDigest,
} from "../../functions/partner-credential";
import {
    PartnerAccessRepository,
    PartnershipView,
} from "../../repositories/interface/partner-repository-interface";

const PUBLIC_FIELDS = ["enabled", "rateBps", "version", "hasAccess", "publicCode"] as const;

export interface PartnerCard {
    enabled: boolean;
    rateBps: number | null;
    version: number;
    hasAccess: boolean;
    publicCode: string;
}

export interface PartnerSaved {
    enabled: boolean;
    rateBps: number | null;
    version: number;
}

export interface PartnerIssued {
    secret: string;
    expiresAt: string;
    version: number;
}

function stale(): PartnerAccessError {
    return new PartnerAccessError("CONFLICT", "STALE_VERSION", "Conflito", "Atualize a ficha e tente de novo.");
}

function missing(): PartnerAccessError {
    return new PartnerAccessError("NOT_FOUND", "NOT_FOUND", "Nao encontrado", "Recurso indisponivel.");
}

export class PartnerAccessService {
    constructor(
        private repo: PartnerAccessRepository,
        private now: () => Date = () => new Date(),
    ) {}

    async get(venueId: string, contactId: string): Promise<PartnerCard> {
        const row = await this.requireOwn(venueId, contactId);
        return this.card(row);
    }

    async save(input: {
        venueId: string;
        contactId: string;
        actorId: string;
        enabled: boolean;
        rateBps: number | null;
        expectedVersion: number;
    }): Promise<PartnerSaved> {
        assertPartnerRate(input.enabled, input.rateBps);
        await this.requireSupplier(input.venueId, input.contactId);
        const current = await this.repo.findPartnership(input.venueId, input.contactId);
        if (current?.sellerManaged) throw missing();
        if (!current && input.expectedVersion !== 0) throw stale();
        const before = current ? await this.repo.countBalances(current.id) : 0;
        let saved: PartnershipView | null;
        if (!current) {
            saved = await this.createWithFreshCode(input);
        } else if (current.version !== input.expectedVersion) {
            throw stale();
        } else {
            saved = await this.repo.updateConfig({
                id: current.id,
                expectedVersion: input.expectedVersion,
                enabled: input.enabled,
                rateBps: input.rateBps,
                actorId: input.actorId,
            });
            if (!saved) throw stale();
        }
        if (!saved) throw stale();
        if (saved.publicCode !== (current?.publicCode ?? saved.publicCode)) {
            throw stale();
        }
        const after = await this.repo.countBalances(saved.id);
        if (after !== before) {
            throw new PartnerAccessError("CONFLICT", "BALANCE_CHANGED", "Conflito", "O saldo da parceria mudou.");
        }
        return { enabled: saved.enabled, rateBps: saved.rateBps, version: saved.version };
    }

    async issue(input: {
        venueId: string;
        contactId: string;
        actorId: string;
        rotate: boolean;
        expectedVersion: number;
    }): Promise<PartnerIssued> {
        const row = await this.requireOwn(input.venueId, input.contactId);
        return this.issueFor(row, input);
    }

    async issueSeller(input: { venueId: string; sellerId: string; actorId: string; rotate: boolean; expectedVersion: number }): Promise<PartnerIssued> {
        return this.issueFor(await this.requireSeller(input.venueId, input.sellerId), input);
    }

    private async issueFor(row: PartnershipView, input: { actorId: string; rotate: boolean; expectedVersion: number }): Promise<PartnerIssued> {
        if (!row.enabled) {
            throw new PartnerAccessError("CONFLICT", "INACTIVE", "Conflito", "A parceria esta inativa.");
        }
        if (row.version !== input.expectedVersion) throw stale();
        if (row.hasSecret && !input.rotate) {
            throw new PartnerAccessError("CONFLICT", "CONFIRM_ROTATION", "Conflito", "Confirme a troca do acesso.");
        }
        const secret = partnerSecret();
        const expiresAt = new Date(this.now().getTime() + PARTNER_LINK_TTL_MS).toISOString();
        const saved = await this.repo.rotateSecret({
            id: row.id,
            expectedVersion: input.expectedVersion,
            secretHash: partnerTokenDigest(secret),
            expiresAt,
            actorId: input.actorId,
        });
        if (!saved) throw stale();
        return { secret, expiresAt, version: saved.version };
    }

    async revoke(input: {
        venueId: string;
        contactId: string;
        actorId: string;
        expectedVersion: number;
    }): Promise<void> {
        const row = await this.requireOwn(input.venueId, input.contactId);
        await this.revokeFor(row, input);
    }

    async revokeSeller(input: { venueId: string; sellerId: string; actorId: string; expectedVersion: number }): Promise<void> {
        await this.revokeFor(await this.requireSeller(input.venueId, input.sellerId), input);
    }

    async getSellerAccess(venueId: string, sellerId: string): Promise<PartnerCard> {
        return this.card(await this.requireSeller(venueId, sellerId));
    }

    private async requireSeller(venueId: string, sellerId: string): Promise<PartnershipView> {
        const row = await this.repo.findPartnershipById(sellerId);
        if (!row || row.venueId !== venueId) throw missing();
        return row;
    }

    private async revokeFor(row: PartnershipView, input: { actorId: string; expectedVersion: number }): Promise<void> {
        if (row.version !== input.expectedVersion) throw stale();
        const result = await this.repo.revokeSecret({
            id: row.id,
            expectedVersion: input.expectedVersion,
            actorId: input.actorId,
            revokedAt: this.now().toISOString(),
        });
        if (result === "conflict") throw stale();
    }

    async openSession(venueId: string, secret: string): Promise<string | null> {
        const digest = partnerTokenDigest(secret);
        const row = await this.repo.findBySecret(venueId, digest);
        if (!row || !row.enabled || !this.accessLive(row)) return null;
        if (!await this.repo.secretMatches(row.id, digest)) return null;
        const token = partnerSecret();
        await this.repo.insertSession({
            venueId,
            partnershipId: row.id,
            digest: partnerTokenDigest(token),
            version: row.accessVersion,
            expiresAt: new Date(this.now().getTime() + PARTNER_SESSION_TTL_MS).toISOString(),
        });
        return token;
    }

    async consultSession(venueId: string, sessionToken: string): Promise<boolean> {
        const session = await this.repo.findSession(partnerTokenDigest(sessionToken));
        if (!session || session.venueId !== venueId || session.revokedAt) return false;
        if (session.expiresAt <= this.now().toISOString()) return false;
        const row = await this.repo.findPartnershipById(session.partnershipId);
        if (!row || row.venueId !== venueId || !row.enabled || !row.hasSecret) return false;
        if (row.accessVersion !== session.version) return false;
        if (row.secretExpiresAt && row.secretExpiresAt <= this.now().toISOString()) return false;
        return true;
    }

    card(row: PartnershipView): PartnerCard {
        const card: PartnerCard = {
            enabled: row.enabled,
            rateBps: row.rateBps,
            version: row.version,
            hasAccess: this.accessLive(row),
            publicCode: row.publicCode,
        };
        const keys = Object.keys(card);
        if (keys.some((key) => !PUBLIC_FIELDS.includes(key as typeof PUBLIC_FIELDS[number]))) {
            throw missing();
        }
        return card;
    }

    private accessLive(row: PartnershipView): boolean {
        if (!row.hasSecret) return false;
        if (!row.secretExpiresAt) return false;
        return row.secretExpiresAt > this.now().toISOString();
    }

    private async requireSupplier(venueId: string, contactId: string): Promise<void> {
        const contact = await this.repo.findContact(contactId);
        if (!contact || contact.venueId !== venueId) throw missing();
        if (contact.type !== "SUPPLIER") {
            throw new PartnerAccessError("UNPROCESSABLE", "NOT_SUPPLIER", "Fornecedor", "Equipe nao participa da parceria.");
        }
    }

    private async requireOwn(venueId: string, contactId: string): Promise<PartnershipView> {
        await this.requireSupplier(venueId, contactId);
        const row = await this.repo.findPartnership(venueId, contactId);
        if (!row || row.sellerManaged || row.venueId !== venueId || row.contactId !== contactId) throw missing();
        return row;
    }

    private async createWithFreshCode(input: {
        venueId: string;
        contactId: string;
        actorId: string;
        enabled: boolean;
        rateBps: number | null;
    }): Promise<PartnershipView> {
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const publicCode = partnerPublicCode();
            try {
                return await this.repo.createConfigured({
                    venueId: input.venueId,
                    contactId: input.contactId,
                    publicCode,
                    publicDigest: partnerCodeDigest(publicCode),
                    enabled: input.enabled,
                    rateBps: input.rateBps,
                    actorId: input.actorId,
                });
            } catch (error) {
                if (error instanceof PartnerLinkError && error.code === "DUPLICATE" && attempt < 4) continue;
                throw error;
            }
        }
        throw stale();
    }
}
