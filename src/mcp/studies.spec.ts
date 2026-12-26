import { expect, it, vi } from "vitest"
import { execute } from "./read"
import { DB, Session, listTools } from "./policy"

const lead = "get_lead_time", visits = "get_visit_analytics"
const session: Session = {
  privateAR756: true, commercialStudies: true,
  userId: "U", venueId: "A", organizationId: "O", revision: "R", grant: "G", key: "test", label: "A",
  modes: ["finance", "analytics"], scopes: ["context:read", "commercial:read", "finance:read"],
  rights: ["USE_MCP", "VIEW_VENUE_INFO", "VIEW_VENUE_ANALYSIS", "VIEW_MCP_FINANCE", "VIEW_PROPOSAL_PAYMENTS"]
}
const count = (s: Session) => listTools(s).map(t => t.name)
const params = {year: 2025, basis: "proposal"}
const row = {createdAt:new Date("2025-12-31T23:00:00Z"),startDate:new Date("2026-01-07")}
const dbFor = (rows: unknown[], calendar: unknown[] = []) => ({
  proposal:{findMany:vi.fn().mockResolvedValue(rows)},dateEvent:{findMany:vi.fn().mockResolvedValue(calendar)}
})
it("keeps earlier grants unchanged and expands only the two studies", async()=>{
  const old = {...session,commercialStudies:undefined}
  expect(count(old)).toHaveLength(5)
  expect(count(session)).toEqual([...count(old),lead,visits].sort())
  const result = await execute({} as DB,session,"get_data_capabilities",{})
  expect(result.data).toMatchObject({available:expect.arrayContaining([lead,visits])})
  for(const user of [old,{...session,rights:["USE_MCP"]},{...session,scopes:[]},{...session,modes:[]}]) {
    for(const tool of [lead,visits]){
      expect(count(user)).not.toContain(tool)
      await expect(execute({} as DB,user,tool,{})).rejects.toThrow("UNSUPPORTED")
    }
  }
})
it("uses civil creation year and hides the whole partition with a small cell",async()=>{
  const db=dbFor([...Array(6).fill(row),{...row,startDate:new Date("2026-02-10")}])
  const result=await execute(db as unknown as DB,session,lead,params)
  expect(result.data).toMatchObject({considered:7,leadMedianDays:7,buckets:null})
  expect(db.proposal.findMany.mock.calls[0][0].where).toMatchObject({venueId:"A",approved:true,
    createdAt:{gte:new Date("2025-01-01T03:00Z"),lt:new Date("2026-01-01T03:00Z")}})
  for(const change of [{basis:"contract"},{category:"OTHER"},{venueId:"B"}])
    await expect(execute(db as unknown as DB,session,lead,{...params,...change})).rejects.toThrow("INVALID_ARGUMENT")
})
it("does not inherit the private small group exception",async()=>{
  const db=dbFor([row],[{proposalId:null,startDate:row.createdAt}]) as unknown as DB
  await expect(execute(db,session,lead,params)).rejects.toThrow("SUPPRESSED")
  await expect(execute(db,session,visits,{year:2025})).rejects.toThrow("SUPPRESSED")
})
it("deduplicates proposals and does not read closing details",async()=>{
  const proposals=Array.from({length:10},(_,i)=>({id:"p"+i,approved:i<5}))
  const calendar=proposals.map(p=>({proposalId:p.id,startDate:new Date("2021-06-01")}))
  const db=dbFor(proposals,[...calendar,...calendar])
  const result=await execute(db as unknown as DB,session,visits,{year:2021})
  expect(result.data).toMatchObject({considered:10,approved:5,medianSample:null})
  expect(result.measures).toContainEqual(expect.objectContaining({key:"visitRate",value:0.5}))
  expect(db.dateEvent.findMany).toHaveBeenCalledTimes(1)
  expect(db.proposal.findMany.mock.calls[0][0].where.venueId).toBe("A")
  expect(db.dateEvent.findMany.mock.calls[0][0].where.venueId).toBe("A")
})
it("returns safe annual totals only when the complement is small",async()=>{
  const proposals=Array.from({length:6},(_,i)=>({id:"p"+i,approved:i===0}))
  const calendar=proposals.map(p=>({proposalId:p.id,startDate:new Date("2021-06-01")}))
  const db=dbFor(proposals,[...calendar,{proposalId:null,startDate:new Date("2021-07-01")}])
  const result=await execute(db as unknown as DB,session,visits,{year:2021})
  expect(result.measures).toEqual([expect.objectContaining({key:"scheduled",value:7})])
  expect(result.data).toMatchObject({considered:null,approved:null})
  await expect(execute(dbFor([],calendar) as unknown as DB,session,visits,{year:2021})).rejects.toThrow("NO_COVERAGE")
})
