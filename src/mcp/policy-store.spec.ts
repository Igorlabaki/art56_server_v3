import { expect,it } from "vitest";
import { testStore } from "./policy-test-db";

it("consumes once, expires without a purge and rolls back a decision write failure", async()=>{
  const { store,db,stamp,advance }=testStore();
  const d = { pending:"p",expected:"request",consent:"c",decision:"d",action:"allow" as const,
    grant:"grant",until:stamp+300,answer:"decision" };
  await store.insert("p","request",stamp+60);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON McpPolicyState WHEN NEW.stateKey='d' BEGIN SELECT RAISE(ABORT,'failed'); END");
  await expect(store.decide(d)).rejects.toThrow();
  expect(await store.get("c")).toBeNull();
  db.exec("DROP TRIGGER fail");
  expect(await Promise.all([store.decide(d),store.decide(d)])).toEqual([true,false]);
  expect(await Promise.all([store.take("d"),store.take("d")])).toEqual(["decision",null]);
  await store.insert("p","request",stamp+60);
  advance(60);
  expect(await store.decide(d)).toBe(false);
  expect(await store.get("c")).toBe("grant");
  advance(240);
  expect(await store.get("c")).toBeNull();
  db.close();
});
it("enforces shared concurrency until explicit release, including abandoned requests",async()=>{
  const { store,db,advance }=testStore();
  for(let n=0;n<8;n++) expect(await store.acquire("g",String(n%4),String(n))).toBe(true);
  advance(100);
  expect(await store.acquire("q","other","new")).toBe(false);
  await store.release("0");
  expect(await store.acquire("q","1","new")).toBe(false);
  expect(await store.acquire("q","0","new")).toBe(true);
  db.close();
});
it("bounds rolling limits across grants and venues and expires audit records",async()=>{
  const {store,db,advance}=testStore();
  for(let n=0;n<30;n++){
    expect(await store.acquire("g","v",String(n))).toBe(true);
    await store.release(String(n));
  }
  expect(await store.acquire("g","v","x")).toBe(false);
  advance(60);
  expect(await store.acquire("g","v","x")).toBe(true);
  for(let n=0;n<3;n++) expect(await store.quota("g","v")).toBe(true);
  expect(await store.quota("h","v")).toBe(false);
  expect(await store.quota("g","b")).toBe(false);
  advance(86400);
  expect(await store.quota("g","v")).toBe(true);
  await store.audit("id","minimal");
  expect(await store.get("p/audit:id")).toBe("minimal");
  advance(2592000);
  expect(await store.get("p/audit:id")).toBeNull();
  db.close();
  await expect(store.acquire("g","v","x")).rejects.toThrow();
});
