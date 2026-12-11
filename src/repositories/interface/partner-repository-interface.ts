export interface PartnerContactRow {
    id: string;
    venueId: string;
    type: string | null;
}

export interface PartnershipView {
    id: string;
    venueId: string;
    contactId: string | null;
    sellerName?: string | null;
    sellerManaged?: boolean;
    enabled: boolean;
    rateBps: number | null;
    publicCode: string;
    version: number;
    accessVersion: number;
    hasSecret: boolean;
    revokedAt: string | null;
    secretExpiresAt: string | null;
}

export interface PortalSessionView {
    partnershipId: string;
    venueId: string;
    version: number;
    expiresAt: string;
    revokedAt: string | null;
}

export interface PartnerAccessRepository {
    findContact(contactId: string): Promise<PartnerContactRow | null>;
    findPartnership(venueId: string, contactId: string): Promise<PartnershipView | null>;
    findPartnershipById(id: string): Promise<PartnershipView | null>;
    findBySecret(venueId: string, secretHash: Buffer): Promise<PartnershipView | null>;
    createConfigured(input: {
        venueId: string;
        contactId: string | null;
        sellerName?: string;
        publicCode: string;
        publicDigest: Buffer;
        enabled: boolean;
        rateBps: number | null;
        actorId: string;
    }): Promise<PartnershipView>;
    updateConfig(input: {
        id: string;
        expectedVersion: number;
        enabled: boolean;
        rateBps: number | null;
        actorId: string;
    }): Promise<PartnershipView | null>;
    rotateSecret(input: {
        id: string;
        expectedVersion: number;
        secretHash: Buffer;
        expiresAt: string;
        actorId: string;
    }): Promise<PartnershipView | null>;
    revokeSecret(input: {
        id: string;
        expectedVersion: number;
        actorId: string;
        revokedAt: string;
    }): Promise<"revoked" | "already" | "conflict">;
    secretMatches(partnershipId: string, secretHash: Buffer): Promise<boolean>;
    insertSession(input: {
        venueId: string;
        partnershipId: string;
        digest: Buffer;
        version: number;
        expiresAt: string;
    }): Promise<void>;
    findSession(digest: Buffer): Promise<PortalSessionView | null>;
    countBalances(partnershipId: string): Promise<number>;
}
