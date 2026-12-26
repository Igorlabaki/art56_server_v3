import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runtime } from "./runtime";
import { DB, allowed, sign } from "./policy";
import { execute } from "./read";
import { privateConsent } from "./private-ar756";
import { createHash } from "node:crypto";

// Only the external identity provider and persistence boundaries are replaced.
const mocks = vi.hoisted(() => ({ token: vi.fn(), get: vi.fn(), membership: vi.fn() }));
vi.mock("./auth0", () => ({ auth0Verifier: () => mocks.token }));
vi.mock("./policy-store", () => ({ policyStore: () => ({ get: mocks.get }) }));
vi.mock("../middleware/ensureAuthenticate", () => ({ ensureAuthenticate: vi.fn() }));
vi.mock("@prisma/client", async (original) => ({
  ...await original<typeof import("@prisma/client")>(),
  PrismaClient: class { userVenuePermission = { findFirst: mocks.membership }; },
}));

const issuer = "https://login.example/", resource = "https://api.example/mcp/v1";
const rights = ["USE_MCP","VIEW_VENUE_INFO","VIEW_VENUE_ANALYSIS","VIEW_MCP_FINANCE","VIEW_PROPOSAL_PAYMENTS"];
const scopes = ["context:read","commercial:read","finance:read"];
const venues = [
  { id:"A", organizationId:"one", unit:1000, count:5 },
  { id:"B", organizationId:"one", unit:3000, count:6 },
  { id:"C", organizationId:"two", unit:7000, count:7 },
];
const date = new Date("2025-05-18T12:00:00Z");
const sales = venues.flatMap(v => Array.from({length:v.count}, (_,i) => ({
  id:v.id+i, venueId:v.id, approved:true, totalAmount:v.unit, amountPaid:v.unit/4,
  startDate:date, guestNumber:50, trafficSource:"OTHER", eventCategory:"OTHER",
})));
const payments = sales.map(x => ({venueId:x.venueId, proposalId:x.id, paymentDate:date,
  proposal:{venueId:x.venueId,startDate:x.startDate}, amount:x.amountPaid}));
function reader(rows = payments) {
  return {
    venue:{findFirst:async ({where}: {where:{id:string; organizationId:string}}) => {
      const v = venues.find(x => x.id === where.id && x.organizationId === where.organizationId);
      return v && {name:"Casa "+v.id, maxGuest:100,hasOvernightStay:false};
    }},
    proposal:{findMany:async ({where}: {where:{venueId?:string}}) =>
      sales.filter(x => !where.venueId || x.venueId === where.venueId)},
    payment:{findMany:async ({where}: {where:{venueId?:string; proposalId?:{in:string[]}}}) =>
      rows.filter(x => (!where.venueId || x.venueId === where.venueId) &&
        (!where.proposalId || where.proposalId.in.includes(x.proposalId)))},
  } as unknown as DB;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VERCEL_ENV","test");
  for(const [key,value] of Object.entries({
    OAUTH_ISSUER:issuer, OAUTH_PROVIDER:"auth0", OAUTH_CLIENT_ID:"pilot", RESOURCE_URL:resource,
    SIGNING_KEY:"a".repeat(40), BRIDGE_TOKEN:"b".repeat(40), PANEL_URL:"https://panel.example",
    READER_DATABASE_URL:"mysql://reader@db.example/test", POLICY_DATABASE_URL:"mysql://policy@db.example/test",
    ORIGINS:"https://chat.example", MAX_CONCURRENT:"1",
  })) vi.stubEnv("EVENTHUB_MCP_"+key,value);
});
afterEach(() => {vi.unstubAllEnvs();});

function connect(v=venues[0]) {
  const exp = Math.floor(Date.now()/1000)+300;
  const grant = { userId:"user", sub:"subject", venueId:v.id, organizationId:v.organizationId,
    revision:"grant-"+v.id, issuer, clientId:"pilot", resource, scopes, rights, expiresAt:exp,
    active:true, modes:["analytics","finance"] };
  const token = {active:true, iss:issuer, sub:grant.sub, aud:resource, client_id:"pilot", exp,
    scope:scopes.join(" "), grant_id:grant.revision, token_type:"Bearer", token_use:"access_token"};
  mocks.token.mockResolvedValue(token);
  mocks.get.mockImplementation(async () => JSON.stringify(grant));
  mocks.membership.mockImplementation(async ({where}) => {
    expect(where).toMatchObject({venueId:v.id, venue:{organizationId:v.organizationId},
      userOrganization:{organizationId:v.organizationId,userId:"user"}});
    return {id:"membership-"+v.id, accessRevision:1, permissions:rights.join(","), venue:{name:"Casa "+v.id}};
  });
  return {rt:runtime(), grant, token};
}

it.each(venues)("isolates profile, sales, receipts and balances for $id", async v => {
  const {rt} = connect(v);
  const session = (await rt.authenticate("test"))!;
  const read = (name:string,args:object) => execute(reader(),session,"get_"+name,args);
  const total = v.unit*v.count*100;
  expect(await read("business_context",{})).toMatchObject({data:{identity:"Casa "+v.id}});
  expect(await read("commercial_analytics",{year:2025})).toMatchObject({data:{current:{
    summary:expect.arrayContaining([expect.objectContaining({key:"contractedRevenue",value:total})])}}});
  for (const mode of ["flow","cohort"]) {
    const expected = mode==="flow" ? {receivedCents:total/4} :
      {contractedCents:total,appliedCents:total/4,outstandingCents:total*3/4};
    expect(await read("financial_summary",{year:2025,mode})).toMatchObject({
      data:{rows:expect.arrayContaining([expect.objectContaining({month:5,...expected})])}});
  }
  expect(allowed(session)).not.toContain("get_commercial_records");
  for(const key of ["venueId","organizationId","userId"])
    await expect(read("commercial_analytics",{year:2025,[key]:"other"})).rejects.toThrow("INVALID_ARGUMENT");
});

it("rejects a payment linked to a proposal in another venue in both reports",async()=>{
  const session = (await connect().rt.authenticate("test"))!;
  const db = reader([{...payments[0],proposal:{...payments[0].proposal,venueId:"B"}},...payments.slice(1)]);
  for(const mode of ["flow","cohort"])
    await expect(execute(db,session,"get_financial_summary",{year:2025,mode})).rejects.toThrow("NO_COVERAGE");
});

it("rechecks membership, consent revision, scopes and payment rights",async()=>{
  const {rt,grant,token} = connect();
  const auth = () => rt.authenticate("test");
  const first = (await auth())!;
  expect(allowed(first)).toContain("get_financial_summary");
  mocks.membership.mockResolvedValueOnce(null);
  expect(await auth()).toBeNull();
  mocks.membership.mockResolvedValueOnce({id:"A",accessRevision:2,permissions:rights.slice(0,-1).join(","),venue:{name:"A"}});
  expect(allowed((await auth())!)).not.toContain("get_financial_summary");
  mocks.token.mockResolvedValueOnce({...token,scope:"context:read"});
  expect(allowed((await auth())!)).toEqual(["get_business_context","get_data_capabilities","get_metric_definitions"]);
  mocks.get.mockResolvedValueOnce(null);
  expect(await auth()).toBeNull();
  grant.venueId="B";
  grant.revision="grant-B";
  expect(await auth()).toBeNull();
  const next = (await connect(venues[1]).rt.authenticate("test"))!;
  expect(sign(first,"ref","1")).not.toEqual(sign(next,"ref","1"));
});

it("limits the preview to A and B with current membership and excludes C", async () => {
  const url = "https://art56-server-v3-git-mcp-policy-state-igorlabakis-projects.vercel.app/mcp/v1";
  const fixture = { ...venues[0], id:"mcp-fixture-venue", organizationId:"mcp-fixture-org" };
  const { grant, token } = connect(fixture);
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "mcp-policy-state");
  vi.stubEnv("EVENTHUB_MCP_RESOURCE_URL", url);
  vi.stubEnv("EVENTHUB_MCP_TEST_SUBJECT", token.sub);
  grant.resource = token.aud = url;
  grant.userId = "mcp-fixture-user";
  mocks.membership.mockResolvedValue({
    id:"link",accessRevision:1,permissions:rights.join(","),venue:{name:"Fixture"},
  });
  const rt = runtime();
  expect(await rt.authenticate("test")).toMatchObject({venueId:fixture.id});
  const second = {...grant,venueId:"mcp-fixture-venue-b",revision:"second"};
  mocks.get.mockResolvedValueOnce(JSON.stringify(second));
  expect(await rt.authenticate("test")).toBeNull();
  mocks.get.mockResolvedValue(JSON.stringify(second));
  mocks.token.mockResolvedValue({...token,grant_id:"second"});
  expect(await rt.authenticate("test")).toMatchObject({venueId:second.venueId});
  mocks.membership.mockResolvedValueOnce(null);
  expect(await rt.authenticate("test")).toBeNull();
  mocks.token.mockResolvedValue(token);
  for (const change of [{venueId:"mcp-fixture-venue-c"}, {venueId:second.venueId,organizationId:"mcp-fixture-org-c"}, {organizationId:"two"}, {userId:"another"}]) {
    mocks.get.mockResolvedValueOnce(JSON.stringify({...grant,...change}));
    expect(await rt.authenticate("test")).toBeNull();
  }
  mocks.token.mockResolvedValueOnce({...token,sub:"another"});
  mocks.get.mockResolvedValueOnce(JSON.stringify({...grant,sub:"another"}));
  expect(await rt.authenticate("test")).toBeNull();
  expect(mocks.membership).toHaveBeenCalledTimes(3);
});

it("keeps the private branch closed until configured and pins all four identity fields", async () => {
  const { grant, token } = connect();
  vi.stubEnv("VERCEL_ENV","preview");
  vi.stubEnv("VERCEL_BRANCH_URL","api.example");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF","mcp-ar756-private");
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_ENABLED","false");
  expect(() => runtime()).toThrow("Private deployment not configured");
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_ENABLED","true");
  for(const [role,login] of [["CONTROL","policy"],["READER","reader"]]){
    vi.stubEnv("EVENTHUB_MCP_"+role+"_PIN",createHash("sha256").update(login).digest("hex"));
    vi.stubEnv("EVENTHUB_MCP_"+(role==="CONTROL"?"POLICY":"READER")+"_DATABASE_URL",
      "mysql://"+login+"@mock.psdb.cloud/ar756?sslaccept=strict");
  }
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_GOOGLE_ID","123456789012");
  vi.stubEnv("EVENTHUB_MCP_GOOGLE_CLIENT","client");
  vi.stubEnv("EVENTHUB_MCP_GOOGLE_SECRET","synthetic");
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_SUBJECT",grant.sub);
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_USER_ID",grant.userId);
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_ORG_ID",grant.organizationId);
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_VENUE_ID",grant.venueId);
  const rt = runtime();
  const link = {id:"link", accessRevision:1, permissions:rights.join(","),venue:{name:"AR756"}};
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_AVAILABILITY","true");
  vi.stubEnv("EVENTHUB_MCP_PRIVATE_OCCUPANCY","true");
  const active=runtime();
  expect(active.supportedScopes).toContain("agenda:read");
  const agendaGrant={...grant,scopes:[...scopes,"agenda:read"],rights:[...rights,"VIEW_VENUE_EVENTS"]};
  const agendaLink={...link,permissions:agendaGrant.rights.join(",")};
  async function discover(server:typeof rt,choices:object,scope=agendaGrant.scopes.join(" "),membership=agendaLink){
    mocks.get.mockResolvedValueOnce(JSON.stringify({...agendaGrant,...choices}));
    mocks.token.mockResolvedValueOnce({...token,scope});
    mocks.membership.mockResolvedValueOnce(membership);
    return allowed((await server.authenticate("test"))!).filter(n=>n==="get_availability"||n==="get_occupancy");
  }
  const both={availability:true,occupancy:true};
  expect(await discover(rt,both)).toEqual([]);
  expect(await discover(active,{})).toEqual([]);
  expect(await discover(active,both,token.scope)).toEqual([]);
  expect(await discover(active,both,undefined,link)).toEqual(["get_occupancy"]);
  expect(await discover(active,{availability:true})).toEqual(["get_availability"]);
  expect(await discover(active,both)).toEqual(["get_availability","get_occupancy"]);
  vi.stubEnv("EVENTHUB_MCP_CONTROL_PIN", "wrong-credential");
  expect(() => runtime()).toThrow("Private deployment not configured");
  expect(rt.supportedScopes).toEqual([...scopes,"offline_access"]);
  mocks.membership.mockResolvedValue(link);
  const session = (await rt.authenticate("test"))!;
  const single = {
    proposal:{findMany:async()=>[sales[0]]},
    payment:{findMany:async()=>[payments[0]]},
  } as unknown as DB;
  const normal = {...session,privateAR756:false};
  for (const mode of ["flow","cohort"]) {
    const args = {year:2025,mode};
    const expected = mode==="flow" ? {flowCents:25000} :
      {contractedCents:100000,appliedCents:25000,outstandingCents:75000};
    expect(await execute(single,session,"get_financial_summary",args)).toMatchObject({
      data:{rows:expect.arrayContaining([expect.objectContaining({month:5,...expected})])}});
    const legacy = mode === "flow" ? {receivedCents:25000} : expected;
    expect(await execute(single,normal,"get_financial_summary",args)).toMatchObject({
      data:{rows:expect.arrayContaining([expect.objectContaining({month:5,...legacy})])}});
    await expect(execute(single,normal,"get_financial_summary",{...args,privateAR756:true})).rejects.toThrow("INVALID_ARGUMENT");
  }
  await expect(execute(single,normal,"get_commercial_analytics",{year:2025})).resolves.toHaveProperty("data");
  expect(await execute(single,session,"get_commercial_analytics",{year:2025})).toMatchObject({
    data:{current:{summary:{approvedCents:100000}}}});
  expect(allowed(session)).toEqual(["get_business_context","get_commercial_analytics",
    "get_data_capabilities","get_financial_summary","get_metric_definitions"]);
  expect(mocks.membership).toHaveBeenCalledWith(expect.objectContaining({
    where:expect.objectContaining({userOrganization:expect.objectContaining({
      user:{id:grant.userId,googleId:"123456789012"}, userId:grant.userId, organizationId:grant.organizationId,
    })}),
  }));
  for (const field of ["sub","userId","venueId","organizationId"]) {
    mocks.get.mockResolvedValueOnce(JSON.stringify({...grant,[field]:"other"}));
    expect(await rt.authenticate("test")).toBeNull();
  }
  mocks.membership.mockResolvedValueOnce({...link,permissions:"VIEW_VENUE_INFO"});
  expect(await rt.authenticate("test")).toBeNull();
  mocks.membership.mockResolvedValueOnce({...link,venue:{name:"other"}});
  expect(await rt.authenticate("test")).toBeNull();
  await expect(execute(reader(),session,"get_commercial_records",{})).rejects.toThrow("UNSUPPORTED");
  const request = {...grant,consentUntil:2592001};
  expect(privateConsent(grant,request,1)).toBe(true);
  for (const change of [{sub:"other"},{userId:"other"},{consentUntil:2592002},{consentUntil:1},
    {scopes:["records:read"]},{modes:["records"]}]) {
    expect(privateConsent(grant,{...request,...change},1)).toBe(false);
  }
});
