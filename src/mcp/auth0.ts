import type { JWTVerifyGetKey } from "jose";
const loadJose: () => Promise<typeof import("jose")> = require("./load-jose.cjs");

export function auth0Verifier(issuer: string, audience: string, client: string,
  keys?: JWTVerifyGetKey) {
  if (issuer !== new URL(issuer).origin + "/" || !issuer.startsWith("https://") || audience === client)
    throw new Error("Invalid Auth0 configuration");
  return async (token: string) => {
    try {
      const { createRemoteJWKSet, jwtVerify } = await loadJose();
      keys ??= createRemoteJWKSet(new URL(".well-known/jwks.json", issuer), { timeoutDuration: 1800 });
      const { payload } = await jwtVerify(token, keys, {
        issuer, audience, algorithms: ["RS256"], requiredClaims: ["sub", "iat", "exp", "scope", "azp"],
        maxTokenAge: "1h",
      });
      if (payload.azp !== client || payload.gty === "client-credentials" ||
          typeof payload[audience + "/grant_id"] !== "string" ||
          typeof payload.scope !== "string" || !payload.scope.split(" ").some(s => s.endsWith(":read"))) return null;
      return { active: true, iss: payload.iss, sub: payload.sub, aud: payload.aud, exp: payload.exp,
        client_id: payload.azp, scope: payload.scope, grant_id: payload[audience + "/grant_id"],
        token_type: "Bearer", token_use: "access_token" };
    } catch {
      return null;
    }
  };
}
