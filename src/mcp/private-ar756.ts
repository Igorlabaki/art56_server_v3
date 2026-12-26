export type PrivateBinding = {
  googleId: string;
  sub: string;
  userId: string;
  organizationId: string;
  venueId: string;
};

export const privateScopes = ["context:read", "commercial:read", "finance:read"];
export type AgendaFeatures={availability?:boolean;occupancy?:boolean;pricing?:boolean;services?:boolean};
export function scopesFor(features:AgendaFeatures={}){
 return [...privateScopes,
   ...(features.availability || features.occupancy ? ["agenda:read"] : []),
   ...(features.pricing ? ["pricing:read"] : []),
   ...(features.services ? ["services:read"] : [])];
}
export const privateConsentSeconds = 30 * 86400;

export function matchesPrivateGrant(binding: PrivateBinding, grant: Omit<PrivateBinding,"googleId">) {
  return grant.sub === binding.sub && grant.userId === binding.userId &&
    grant.organizationId === binding.organizationId && grant.venueId === binding.venueId;
}

export function privateConsent(binding: Pick<PrivateBinding,"userId"|"sub">, request: {
  userId: string; sub: string; scopes: string[]; modes: string[]; consentUntil: number;
}, now: number, features:AgendaFeatures={}) {
  return request.userId === binding.userId && request.sub === binding.sub &&
    request.consentUntil > now && request.consentUntil <= now + privateConsentSeconds &&
    request.scopes.length > 0 && new Set(request.scopes).size === request.scopes.length && request.scopes.every(scope => scopesFor(features).includes(scope)) &&
    request.modes.every(mode => (mode === "analytics" && request.scopes.includes("commercial:read")) ||
      (mode === "finance" && request.scopes.includes("finance:read")));
}
