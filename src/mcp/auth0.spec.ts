import { it, expect, vi } from "vitest";
import { SignJWT, generateKeyPair } from "jose";
import { auth0Verifier } from "./auth0";
import { checkGoogleProfile } from "./private-identity";

it("only accepts a verified Google profile bound to the same signed subject and nonce",async()=>{
  const claims={sub:"google-oauth2|123",nonce:"session"};
  const info=vi.fn(async()=>({sub:claims.sub,email_verified:true}));
  const check=(patch:object)=>checkGoogleProfile({...claims,...patch},"session","123",info);
  expect(await check({email_verified:true})).toBe(true);
  for(const bad of [{sub:"other"},{nonce:"other"},{email_verified:false},{email_verified:"true"}])
    expect(await check(bad)).toBe(false);
  expect(info).not.toHaveBeenCalled();
  expect(await check({})).toBe(true);
  info.mockResolvedValueOnce({sub:"other",email_verified:true});
  expect(await check({})).toBe(false);
});
const action = require("../../scripts/mcp-auth0-action.cjs");

it("restricts the private connector to its verified subject, PKCE and delegated scopes", async () => {
  const privateAction = require("../../scripts/mcp-private-action.cjs");
  const resource = "https://art56-server-v3-git-mcp-ar756-private-igorlabakis-projects.vercel.app/mcp/v1";
  const ticket = "x".repeat(43);
  const event = {
    client:{client_id:"tpc_cSQ7E53JWJsikkfBQswVj8"}, resource_server:{identifier:resource},
    secrets:{SUBJECT:"verified",EVENTHUB_USER:"user",BRIDGE_TOKEN:"test"},
    user:{user_id:"verified",email_verified:true},request:{query:{code_challenge_method:"S256",code_challenge:"test"}},
    transaction:{requested_scopes:["context:read","commercial:read","finance:read","records:read","pricing:read","services:read"]},
  };
  const api={access:{deny:vi.fn()},redirect:{canRedirect:()=>true,sendUserTo:vi.fn()},transaction:{setMetadata:vi.fn()}};
  const mock=vi.fn().mockResolvedValueOnce(Response.json({ticket,consentUrl:new URL(resource).origin+"/mcp/consent#"+ticket}));
  vi.stubGlobal("fetch",mock);
  try {
    for (const change of [{user:{...event.user,user_id:"other"}},{user:{...event.user,email_verified:false}},{request:{query:{}}}]) {
      await privateAction.onExecutePostLogin({...event,...change},api);
    }
    expect(api.access.deny).toHaveBeenCalledTimes(3);
    expect(mock).not.toHaveBeenCalled();
    await privateAction.onExecutePostLogin(event,api);
    expect(JSON.parse(mock.mock.calls[0][1].body)).toMatchObject({
      scopes:["context:read","commercial:read","finance:read","pricing:read","services:read"],modes:["analytics","finance"],
    });
    expect(api.redirect.sendUserTo).toHaveBeenCalledOnce();
  } finally {vi.unstubAllGlobals();}
});

it("limits preview consent to requested aggregate scopes", async () => {
  const preview = require("../../scripts/mcp-preview-action.cjs");
  const resource = "https://art56-server-v3-git-mcp-policy-state-igorlabakis-projects.vercel.app/mcp/v1";
  const mock = vi.fn(async () => Response.json({ticket:"invalid", consentUrl:""}));
  vi.stubGlobal("fetch", mock);
  try {
    for (const extended of [false, true]) {
      const scopes = extended ? ["context:read","commercial:read","finance:read"] : ["context:read"];
      await preview.onExecutePostLogin({
        client:{client_id:"tpc_kPaLso9wVUBkbsTQHywaZs"},resource_server:{identifier:resource},
        user:{user_id:"test",email_verified:true},secrets:{TEST_SUBJECT:"test"},
        transaction:{requested_scopes:[...scopes,"records:read","pricing:read"]},
      }, {redirect:{canRedirect:()=>true}, access:{deny:vi.fn()}});
      expect(mock).toHaveBeenLastCalledWith(expect.anything(),expect.objectContaining({
        body: expect.stringContaining(JSON.stringify(scopes)),
      }));
    }
  } finally { vi.unstubAllGlobals(); }
});

it("requires an issuer-bound RS256 token with the expected client, audience and consent", async () => {
  const issuer="https://login.example/", audience="https://api.example/mcp/v1";
  const pair=await generateKeyPair("RS256");
  const verify=auth0Verifier(issuer,audience,"pilot",async()=>pair.publicKey);
  const claim=audience+"/grant_id";
  const sign=(overrides:Record<string,unknown>)=>new SignJWT({iss:issuer,sub:"test",aud:audience,
    azp:"pilot",scope:"context:read",[claim]:"decision",exp:Math.floor(Date.now()/1000)+60,...overrides})
    .setProtectedHeader({alg:"RS256"}).setIssuedAt().sign(pair.privateKey);
  expect(await verify(await sign({}))).toMatchObject({grant_id:"decision"});
  for(const bad of [{iss:"wrong"},{azp:"wrong"},{aud:"other"},{exp:1},{[claim]:undefined},{scope:"openid"}])
    expect(await verify(await sign(bad))).toBeNull();
  expect(await verify("invalid")).toBeNull();
});

it("resumes only the recorded transaction for the linked subject and rejects cancellation",async()=>{
  const ticket="x".repeat(43), resource="https://art56-server-v3.vercel.app/mcp/v1";
  const event={client:{client_id:"tpc_kPaLso9wVUBkbsTQHywaZs"},secrets:{EVENTHUB_MCP_BRIDGE_TOKEN:"x".repeat(32)},
    user:{user_id:"test",email_verified:true,app_metadata:{eventhub_user_id:"u"}},
    transaction:{protocol:"oidc-basic-profile",requested_scopes:["context:read"],metadata:{}},
    request:{query:{code_challenge_method:"S256",code_challenge:"test"}},resource_server:{identifier:resource}};
  const api={access:{deny:vi.fn()},accessToken:{setCustomClaim:vi.fn()},redirect:{canRedirect:()=>true,sendUserTo:vi.fn()},
    transaction:{setMetadata:(k:string,v:string)=>Object.assign(event.transaction.metadata,{[k]:v})}};
  const mock=vi.fn().mockResolvedValueOnce(Response.json({ticket,consentUrl:"https://event-hub-dashboard.vercel.app/mcp/consent#"+ticket}));
  vi.stubGlobal("fetch",mock);
  try {
    await action.onExecutePostLogin({...event,user:{...event.user,app_metadata:{}}},api);
    expect(mock).not.toHaveBeenCalled();
    await action.onExecutePostLogin(event,api);
    expect(api.redirect.sendUserTo).toHaveBeenCalledOnce();
    for(const [sub,decision] of [["other","allow"],["test","cancel"],["test","allow"]]){
      mock.mockResolvedValueOnce(Response.json({sub,action:decision,grant_id:"grant"}));
      await action.onContinuePostLogin(event,api);
    }
    expect(api.access.deny).toHaveBeenCalledTimes(3);
    expect(api.accessToken.setCustomClaim).toHaveBeenCalledOnce();
    expect(api.accessToken.setCustomClaim).toHaveBeenCalledWith(resource+"/grant_id","grant");
  } finally {vi.unstubAllGlobals();}
});
