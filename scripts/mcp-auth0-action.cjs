// Auth0 Post Login Action, Node 22. Only the dedicated client enters this flow.
const issuer = "https://dev-e8ljaawcdp5pd2ak.us.auth0.com/";
const clientId = "tpc_kPaLso9wVUBkbsTQHywaZs";
const resource = "https://art56-server-v3.vercel.app/mcp/v1";
const panel = "https://event-hub-dashboard.vercel.app/mcp/consent";
const allowed = ["context:read","agenda:read","pricing:read","commercial:read","finance:read","records:read"];
async function bridge(event, step, body) {
  const secret = event.secrets.EVENTHUB_MCP_BRIDGE_TOKEN;
  if (!secret || secret.length < 32) throw new Error("bridge unavailable");
  const res = await fetch(new URL("/mcp/bridge/" + step, resource), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
    headers: {Authorization: "Bearer " + secret, "Content-Type": "application/json"},
    body: JSON.stringify(body)
  });
  if (res.status !== 200) throw new Error("bridge unavailable");
  return res.json();
}
const deny = api => api.access.deny("Conexão não autorizada pelo EventHub.");
exports.onExecutePostLogin = async (event, api) => {
  if (event.client.client_id !== clientId) return;
  const userId = event.user.app_metadata?.eventhub_user_id;
  const tx = event.transaction;
  if (!userId || !event.user.email_verified || event.resource_server?.identifier !== resource ||
      tx?.protocol !== "oidc-basic-profile" || event.request.query?.code_challenge_method !== "S256" ||
      !event.request.query?.code_challenge || !api.redirect.canRedirect()) return deny(api);
  const scopes = allowed.filter(s => tx.requested_scopes?.includes(s));
  if (!scopes.length) return deny(api);
  const modes = [];
  if (scopes.includes("commercial:read")) {
    modes.push("analytics");
    if (scopes.includes("records:read")) modes.push("records");
  }
  if (scopes.includes("finance:read")) modes.push("finance");
  if (scopes.includes("pricing:read")) modes.push("quote");
  const now = Math.floor(Date.now()/1000);
  try {
    const {ticket, consentUrl} = await bridge(event, "start", {
      issuer, clientId, resource, sub:event.user.user_id, userId, scopes, modes,
      expiresAt: now+480, consentUntil: now+3600
    });
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket) || consentUrl !== panel+"#"+ticket) return deny(api);
    api.transaction.setMetadata("eh_ticket", ticket);
    api.redirect.sendUserTo(consentUrl);
  } catch { return deny(api); }
};
exports.onContinuePostLogin = async (event, api) => {
  const ticket = event.transaction?.metadata?.eh_ticket;
  if (event.client.client_id !== clientId || !ticket || event.resource_server?.identifier !== resource)
    return deny(api);
  try {
    const result = await bridge(event, "result", {ticket});
    if (result.action !== "allow" || result.sub !== event.user.user_id || !result.grant_id)
      return deny(api);
    api.accessToken.setCustomClaim(resource+"/grant_id", result.grant_id);
  } catch { return deny(api); }
};
