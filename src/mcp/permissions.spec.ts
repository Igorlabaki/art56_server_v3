import { expect, it, vi } from "vitest";
import { cacheReader } from "./cache";
import { allowed, effectiveRights, DB, listTools, permitted, Session, tools } from "./policy";
import { execute } from "./read";
import { commercial } from "./analytics";

const user = (...rights: string[]): Session => ({
  userId:"user", organizationId:"org", venueId:"A", revision:"revision", grant:"grant",
  label:"fixture", key:"synthetic", rights:["USE_MCP", ...rights],
  scopes:["context:read","commercial:read","finance:read","agenda:read","pricing:read"],
  modes:["analytics","finance","quote"],
});
const analysis = "VIEW_VENUE_ANALYSIS";
const report = user(analysis);
const pricing = user("VIEW_VENUE_PRICES");
const uncalled = {} as DB;
const input = (s: Session, name: string) => listTools(s).find(t => t.name === name)?.inputSchema;

it("keeps publication, rights, scopes and modes independent for every registered tool", async () => {
  const all = user(...Object.values(tools).flatMap(t=>t[2]),"VIEW_PROPOSAL_PAYMENTS","VIEW_VENUE_CALENDAR");
  all.scopes.push("records:read");
  all.modes.push("records");
  expect(allowed(all)).toHaveLength(12);
  for (const [name,[,scopes,rights,mode]] of Object.entries(tools)) {
    const negatives = [
      ...["USE_MCP",...rights].map(k=>({...all,rights:all.rights.filter(r=>r!==k)})),
      ...scopes.map(k=>({...all,scopes:all.scopes.filter(r=>r!==k)})),
      ...(mode ? [{...all,modes:all.modes.filter(m=>m!==mode)}] : []),
    ];
    for (const denied of negatives) {
      expect(input(denied,name)).toBeUndefined();
      await expect(execute(uncalled,denied,name,{})).rejects.toThrow("UNSUPPORTED");
    }
  }
  expect(allowed({...all,privateAR756:true})).toHaveLength(5);
  expect(allowed({...all,privateAR756:true,commercialStudies:true})).toHaveLength(7);
  expect(permitted(all,"constructor")).toBe(false);
});

it.each(["VIEW_VENUE_CALENDAR","VIEW_PROPOSAL_DATES","VIEW_VENUE_EVENTS"])(
  "matches the calendar reader %s without opening reports or prices", async right => {
    const s=user(right);
    expect(allowed(s)).toContain("get_availability");
    expect(allowed(s)).not.toContain("get_occupancy");
    expect(input(s,"get_availability")).not.toHaveProperty("properties.categoryRef");
    await expect(execute(uncalled,s,"get_pricing",{mode:"catalog"})).rejects.toThrow("UNSUPPORTED");
  },
);

it("separates historical reports from calendar details and the service catalog",async()=>{
  const db={
    dateEvent:{findMany:vi.fn().mockResolvedValue([{
      startDate:new Date("2025-01-01T12:00Z"),endDate:new Date("2025-01-01T13:00Z"),type:"EVENT",
    }])},
    proposal:{findMany:vi.fn().mockResolvedValue([{id:"p",startDate:new Date("2025-01-01")}])},
    proposalService:{findMany:vi.fn().mockResolvedValue([{proposalId:"p",serviceId:"s",amount:12,
      service:{venueId:"A",name:"Service"}}])},
  } as unknown as DB;
  expect(allowed(report)).not.toContain("get_availability");
  expect((await execute(db,report,"get_occupancy",{year:2025})).data)
    .toMatchObject({series:[],minutes:{total:60}});
  expect((await execute(db,report,"get_service_analytics",{year:2025})).data)
    .toMatchObject({rows:[{contracts:1,revenueCents:1200}]});
  await expect(execute(uncalled,report,"get_service_analytics",{year:2025,serviceRef:"other"}))
    .rejects.toThrow("UNSUPPORTED");
  await expect(execute(uncalled,report,"get_occupancy",{year:2025,group:"month"}))
    .rejects.toThrow("UNSUPPORTED");
});

it("allows a catalog without quote or service permissions and blocks hidden variants before reading",async()=>{
  const findMany=vi.fn().mockResolvedValue([{id:"c",name:"Category"}]);
  const db={venueRentalCategory:{findMany}} as unknown as DB;
  expect(input(pricing,"get_pricing")).toMatchObject({properties:{mode:{enum:["catalog"]}}});
  expect((await execute(db,pricing,"get_pricing",{mode:"catalog"})).data)
    .toMatchObject({categories:[{label:"Category"}],services:[]});
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({where:{venueId:"A",archivedAt:null}}));
  const quote={mode:"quote",date:"2099-03-02",startTime:"11:00",durationMinutes:90,
    proposalType:"EVENT",guestCount:20,categoryRef:"c"};
  await expect(execute(db,pricing,"get_pricing",quote)).rejects.toThrow("UNSUPPORTED");
  const simulator=user("VIEW_VENUE_PRICES","VIEW_VENUE_PROPOSALS");
  await expect(execute(db,simulator,"get_pricing",{...quote,optionalRefs:["s"]})).rejects.toThrow("UNSUPPORTED");
  expect(findMany).toHaveBeenCalledTimes(1);
  expect(input(simulator,"get_pricing")).toHaveProperty("oneOf");
  expect(input(simulator,"get_pricing")).not.toHaveProperty("oneOf.1.properties.optionalRefs");
});

it("blocks unauthorized profile cursors before loading the venue",async()=>{
  const s=user("VIEW_VENUE_INFO");
  expect(input(s,"get_business_context")).toMatchObject({properties:{}});
  await expect(execute(uncalled,s,"get_business_context",{section:"services",cursor:"x"}))
    .rejects.toThrow("STALE_CURSOR");
});

it.each([0,1,2,3,4,5,6])("keeps commercial totals and complements for %i proposals",n=>{
  const rows=Array.from({length:n},(_,i)=>({approved:i===0,totalAmount:100,guestNumber:1,
    startDate:new Date("2025-02-02"),eventCategory:"OTHER",trafficSource:"OTHER"}));
  const {summary}=commercial(rows as Parameters<typeof commercial>[0],{} as never);
  expect(summary.find(m=>m.key==="conversion")?.value).toBe(n?1/n:null);
  expect(summary.find(m=>m.key==="unapproved")?.value).toBe(Math.max(0,n-1));
});

it("intersects current and granted rights without adding private capabilities",()=>{
  const granted=["USE_MCP",analysis,"VIEW_VENUE_PRICES"];
  const now=" USE_MCP, VIEW_VENUE_PRICES, VIEW_MCP_FINANCE, USE_MCP ";
  expect(effectiveRights(now,granted,false)).toEqual(["USE_MCP","VIEW_VENUE_PRICES"]);
  expect(effectiveRights(now,granted,true)).toEqual(["USE_MCP"]);
});

it("denies protected filters before querying a cache",async()=>{
  const store=vi.fn(), load=vi.fn();
  const cache=cacheReader(store);
  const s={...report,modes:["cache","analytics"]};
  await expect(cache(s,"get_service_analytics",{year:2025,serviceRef:"foreign"},load))
    .rejects.toThrow("UNSUPPORTED");
  expect(store).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});

it("shows only eligible metric selectors and never grants pricing via a quote mode",async()=>{
  expect(JSON.stringify(input(report,"get_metric_definitions"))).not.toContain("receivedCents");
  expect(JSON.stringify(input(pricing,"get_metric_definitions"))).not.toContain("quoteTotal");
  const s=user("VIEW_VENUE_PROPOSALS");
  expect(allowed(s)).not.toContain("get_pricing");
  await expect(execute(uncalled,s,"get_metric_definitions",{group:"pricing"}))
    .rejects.toThrow("UNSUPPORTED");
});

it.each(["VIEW_PROPOSAL_PAYMENTS","EDIT_PROPOSAL_PAYMENTS"])("preserves financial consent and %s",right=>{
  const s=user(analysis,"VIEW_MCP_FINANCE",right);
  expect(allowed(s)).toContain("get_financial_summary");
  expect(allowed(user(analysis,right))).not.toContain("get_financial_summary");
  expect(allowed(user(analysis,"VIEW_MCP_FINANCE"))).not.toContain("get_financial_summary");
  expect(allowed({...s, scopes:["commercial:read"]})).not.toContain("get_financial_summary");
});

it.each([0,1,2,3,4,5,6])("reconciles payments and service lines for %i authorized contracts",async n=>{
  const date=new Date("2021-05-12T12:00Z");
  const sales=Array.from({length:n},(_,i)=>({
    id:String(i),venueId:"A",startDate:date,totalAmount:100,approved:true,amountPaid:25,
  }));
  const db={
    proposal:{findMany:async()=>sales},
    payment:{findMany:async()=>sales.map(p=>({
      venueId:"A",proposalId:p.id,proposal:p,paymentDate:date,amount:25,
    }))},
    proposalService:{findMany:async()=>sales.map(p=>({
      proposalId:p.id,serviceId:"s",service:{venueId:"A",name:"Service"},amount:10,
    }))},
  } as unknown as DB;
  const finance=user(analysis,"VIEW_PROPOSAL_PAYMENTS","VIEW_MCP_FINANCE");
  for (const privateAR756 of [false,true]) {
    for (const mode of ["flow","cohort"]) {
      const result=await execute(db,{...finance,privateAR756},"get_financial_summary",{year:2021,month:5,mode});
      const expected=mode==="flow" ? {[privateAR756?"flowCents":"receivedCents"]:2500*n}
        : {contractedCents:10000*n,appliedCents:2500*n,outstandingCents:7500*n};
      expect(result.data).toMatchObject({rows:[{month:5,...expected}]});
    }
  }
  const services=await execute(db,report,"get_service_analytics",{year:2021});
  expect(services.data).toMatchObject({rows:n?[{contracts:n,revenueCents:1000*n}]:[]});
});
