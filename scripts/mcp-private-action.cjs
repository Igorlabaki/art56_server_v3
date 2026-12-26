// Auth0 Post Login, isolated to the private connector.
const client = "tpc_cSQ7E53JWJsikkfBQswVj8";
const resource = "https://art56-server-v3-git-mcp-ar756-private-igorlabakis-projects.vercel.app/mcp/v1";
const issuer = "https://dev-e8ljaawcdp5pd2ak.us.auth0.com/";
const deny = api => api.access.deny("Acesso AR756 indisponível. Confira a conta e o consentimento.");
const matches = e => e.resource_server?.identifier === resource && e.user.email_verified === true &&
  e.user.user_id === e.secrets.SUBJECT && !!e.secrets.EVENTHUB_USER;
async function bridge(e,step,body) {
  const r = await fetch(new URL("/mcp/bridge/"+step, resource), {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(8000),
    headers:{Authorization:"Bearer "+e.secrets.BRIDGE_TOKEN,"Content-Type":"application/json"},
    body:JSON.stringify(body)
  });
  if (r.status !== 200) throw Error();
  return r.json();
}
exports.onExecutePostLogin = async (e,api) => {
  if (e.client.client_id !== client) return;
  if (!matches(e)) return deny(api);
  // A refresh must never pick up a later consent from the same account.
  if (e.transaction?.protocol === "oauth2-refresh-token") {
    const grant=e.refresh_token?.metadata?.eh_grant;
    const until=Number(e.refresh_token?.metadata?.eh_until);
    if (typeof grant!=="string" || !/^[0-9a-f-]{36}$/.test(grant) ||
        !Number.isSafeInteger(until) || until<=Date.now()/1000) return deny(api);
    api.refreshToken.setMetadata("eh_grant",grant);
    api.refreshToken.setMetadata("eh_until",String(until));
    api.accessToken.setCustomClaim(resource+"/grant_id",grant);
    return;
  }
  if (!api.redirect.canRedirect() || e.request.query?.code_challenge_method !== "S256" ||
    !e.request.query?.code_challenge) return deny(api);
  const scopes=["context:read","commercial:read","finance:read","agenda:read","pricing:read","services:read"].filter(s=>e.transaction.requested_scopes?.includes(s));
  if (!scopes.length) return deny(api);
  const modes=[];
  if(scopes.includes("commercial:read")) modes.push("analytics");
  if(scopes.includes("finance:read")) modes.push("finance");
  const now=Math.floor(Date.now()/1000);
  try {
    const until=now+(e.transaction.requested_scopes.includes("offline_access")?2592000:3600);
    const {ticket,consentUrl}=await bridge(e,"start",{issuer,clientId:client,resource,
      sub:e.user.user_id,userId:e.secrets.EVENTHUB_USER,scopes,modes,expiresAt:now+480,consentUntil:until});
    if(!/^[a-zA-Z0-9_-]{43}$/.test(ticket)||consentUrl!==new URL(resource).origin+"/mcp/consent#"+ticket)
      return deny(api);
    api.transaction.setMetadata("eh_ticket",ticket);
    api.transaction.setMetadata("eh_until",String(until));
    api.redirect.sendUserTo(consentUrl);
  } catch {return deny(api)}
};
exports.onContinuePostLogin = async(e,api)=>{
  const ticket=e.transaction?.metadata?.eh_ticket;
  if (e.client.client_id !== client || !matches(e) || !ticket) return deny(api);
  try {
    const result=await bridge(e,"result",{ticket});
    if(result.action!=="allow" || result.sub!==e.user.user_id || !result.grant_id) return deny(api);
    if(e.transaction.requested_scopes?.includes("offline_access")){
      api.refreshToken.setMetadata("eh_grant",result.grant_id);
      api.refreshToken.setMetadata("eh_until",e.transaction.metadata.eh_until);
    }
    api.accessToken.setCustomClaim(resource+"/grant_id",result.grant_id);
  } catch {return deny(api)}
};
