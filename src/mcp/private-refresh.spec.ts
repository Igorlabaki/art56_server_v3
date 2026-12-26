import {it,expect,vi} from "vitest";
const action = require("../../scripts/mcp-private-action.cjs");

it.each([["context:read"],["context:read","agenda:read"]].map(scopes=>({scopes})))("rotates only the original private grant, without redirect or lifetime extension", async({scopes})=>{
  const resource="https://art56-server-v3-git-mcp-ar756-private-igorlabakis-projects.vercel.app/mcp/v1";
  const meta:Record<string,string>={}, rt:Record<string,string>={};
  const api={
    redirect:{canRedirect:()=>true,sendUserTo:vi.fn()},
    access:{deny:vi.fn()},accessToken:{setCustomClaim:vi.fn()},
    transaction:{setMetadata:(k:string,v:string)=>meta[k]=v},
    refreshToken:{setMetadata:(k:string,v:string)=>rt[k]=v},
  };
  const e={client:{client_id:"tpc_cSQ7E53JWJsikkfBQswVj8"},resource_server:{identifier:resource},
    user:{user_id:"s",email_verified:true},secrets:{SUBJECT:"s",EVENTHUB_USER:"u"},
    transaction:{metadata:meta,requested_scopes:[...scopes,"offline_access"]},
    request:{query:{code_challenge_method:"S256",code_challenge:"test"}}};
  const ticket="a".repeat(43),grant="12345678-1234-4123-8123-123456789abc";
  const mock=vi.fn().mockResolvedValueOnce(Response.json({ticket,consentUrl:resource.split("/mcp/")[0]+"/mcp/consent#"+ticket}))
    .mockResolvedValueOnce(Response.json({action:"allow",sub:"s",grant_id:grant}));
  vi.stubGlobal("fetch",mock);
  try {
    await action.onExecutePostLogin(e,api);
    const request=JSON.parse(mock.mock.calls[0][1].body);
    expect(request.consentUntil-request.expiresAt).toBe(2592000-480);
    expect(request.scopes).toEqual(scopes);
    await action.onContinuePostLogin(e,api);
    expect(rt).toEqual({eh_grant:grant,eh_until:String(request.consentUntil)});
    const refresh={...e,request:{},transaction:{protocol:"oauth2-refresh-token"},refresh_token:{metadata:{...rt}}};
    await action.onExecutePostLogin(refresh,api);
    expect(api.accessToken.setCustomClaim).toHaveBeenCalledTimes(2);
    expect(api.accessToken.setCustomClaim).toHaveBeenLastCalledWith(resource+"/grant_id",grant);
    expect(rt.eh_until).toBe(String(request.consentUntil));
    for(const change of [{refresh_token:{}},{refresh_token:{metadata:{...rt,eh_until:"1"}}},
      {user:{...e.user,email_verified:false}},{user:{...e.user,user_id:"other"}}]){
      await action.onExecutePostLogin({...refresh,...change},api);
    }
    expect(api.access.deny).toHaveBeenCalledTimes(4);
    expect(api.accessToken.setCustomClaim).toHaveBeenCalledTimes(2);
    expect(api.redirect.sendUserTo).toHaveBeenCalledTimes(1);
    expect(mock).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});
