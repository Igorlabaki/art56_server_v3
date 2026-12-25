// Auth0 Post Login. Scoped to one test resource, client and verified test subject.
const resource = "https://art56-server-v3-git-mcp-policy-state-igorlabakis-projects.vercel.app/mcp/v1";
const panel = "https://event-hub-dashboard-git-mcp-policy-state-igorlabakis-projects.vercel.app/mcp/consent";
const issuer = "https://dev-e8ljaawcdp5pd2ak.us.auth0.com/";
const clientId = "tpc_kPaLso9wVUBkbsTQHywaZs";
const matches = e => e.client.client_id === clientId && e.resource_server?.identifier === resource;
const verified = e => e.user.email_verified && e.user.user_id === e.secrets.TEST_SUBJECT;
async function bridge(e,step,body) {
  const r = await fetch(new URL("/mcp/bridge/"+step,resource), {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(7000),
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+e.secrets.BRIDGE_TOKEN},
    body:JSON.stringify(body)
  });
  if (r.status !== 200) throw new Error("Preview unavailable");
  return r.json();
}
exports.onExecutePostLogin = async (e,api) => {
  if (!matches(e)) return;
  if (!verified(e)) return api.access.deny("Verifique a conta do piloto.");
  if (!api.redirect.canRedirect() || !e.transaction?.requested_scopes?.includes("context:read"))
    return api.access.deny("Solicite context:read no ChatGPT.");
  const now = Math.floor(Date.now()/1000);
  const scopes=["context:read"];
  const modes=[];
  for (const [scope,mode] of [["commercial:read","analytics"],["finance:read","finance"]]) {
    if (e.transaction.requested_scopes.includes(scope)) {
      scopes.push(scope);
      modes.push(mode);
    }
  }
  const {ticket,consentUrl}=await bridge(e,"start",{issuer,clientId,resource,sub:e.user.user_id,
    userId:"mcp-fixture-user",scopes,modes,expiresAt:now+480,consentUntil:now+3600});
  if(!/^[A-Za-z0-9_-]{43}$/.test(ticket) || !consentUrl.startsWith(panel+"#"+ticket+"."))
    return api.access.deny("Solicitação inválida.");
  api.transaction.setMetadata("eh_ticket",ticket);
  api.redirect.sendUserTo(consentUrl);
};
exports.onContinuePostLogin = async (e,api) => {
  const ticket=e.transaction?.metadata?.eh_ticket;
  if(!matches(e)||!verified(e)||!ticket) return api.access.deny("Transação inválida.");
  const result=await bridge(e,"result",{ticket});
  if(result.action!=="allow"||result.sub!==e.user.user_id||!result.grant_id)
    return api.access.deny("Acesso não concedido.");
  api.accessToken.setCustomClaim(resource+"/grant_id",result.grant_id);
};
