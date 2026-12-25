import { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";

type Tx = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;
type Decision = {
  pending: string; expected: string; consent: string; decision: string;
  action: "allow" | "cancel" | "revoke"; grant: string; until: number; answer: string;
};
const slots = z.array(z.object({ id: z.string(), venue: z.string() })).max(8);
const times = z.array(z.number().int()).max(30);

// One primary, including reads. An expired row is never valid, even before cleanup.
async function read(tx: Tx, key: string, lock = false) {
  const rows = await tx.$queryRaw<{payload:string}[]>(Prisma.sql`
    SELECT payload FROM McpPolicyState WHERE stateKey = ${key}
      AND (expiresAt IS NULL OR expiresAt > UNIX_TIMESTAMP())
    ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
  return rows[0]?.payload ?? null;
}
async function write(tx: Tx, key:string, value:string, expiry:number|null) {
  await tx.$executeRaw`INSERT INTO McpPolicyState (stateKey,payload,expiresAt)
    VALUES (${key},${value},${expiry})
    ON DUPLICATE KEY UPDATE payload=${value}, expiresAt=${expiry}`;
}
// Lock even a previously absent counter. All writers acquire keys in the same order.
async function lockRow(tx: Tx, key:string) {
  await tx.$executeRaw`INSERT INTO McpPolicyState (stateKey,payload,expiresAt)
    VALUES (${key},'[]',0) ON DUPLICATE KEY UPDATE stateKey=stateKey`;
  return JSON.parse((await read(tx,key,true)) ?? "[]");
}
async function now(tx:Tx) {
  const [row] = await tx.$queryRaw<{stamp:bigint}[]>`SELECT UNIX_TIMESTAMP() AS stamp`;
  return Number(row.stamp);
}

export function policyStore(db:PrismaClient, prefix:string, maxConcurrent = 8) {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 8)
    throw new Error("Invalid MCP concurrency");
  const pool = prefix+"active";
  const run = <T>(fn:(tx:Tx)=>Promise<T>) => db.$transaction(fn,{maxWait:1000, timeout:3500});
  return {
    get: (key:string) => read(db,key),
    async insert(key:string, payload:string, expiresAt:number) {
      await db.$executeRaw`INSERT INTO McpPolicyState (stateKey,payload,expiresAt)
        VALUES (${key},${payload},${expiresAt})`;
    },
    take: (key:string) => run(async tx=>{
      const raw = await read(tx,key,true);
      if (raw !== null) await tx.$executeRaw`DELETE FROM McpPolicyState WHERE stateKey=${key}`;
      return raw;
    }),
    decide: (d:Decision) => run(async tx=>{
      if (await read(tx,d.pending,true) !== d.expected || d.until <= await now(tx)) return false;
      await tx.$executeRaw`DELETE FROM McpPolicyState WHERE stateKey=${d.pending}`;
      if (d.action === "allow") await write(tx,d.consent,d.grant,d.until);
      if (d.action === "revoke") await tx.$executeRaw`DELETE FROM McpPolicyState WHERE stateKey=${d.consent}`;
      await write(tx,d.decision,d.answer,(await now(tx))+120);
      return true;
    }),
    acquire: (grant:string,venue:string,id:string) => run(async tx=>{
      const active=slots.parse(await lockRow(tx,pool));
      if (active.length>=maxConcurrent || active.filter(a=>a.venue===venue).length>=2 ||
          active.some(a=>a.id===id)) return false;
      const key=prefix+"rate:"+grant;
      const entries=times.parse(await lockRow(tx,key));
      const stamp=await now(tx);
      const recent=entries.filter(t=>t>stamp-60);
      if(recent.length>=30) return false;
      await write(tx,key,JSON.stringify([...recent,stamp]),stamp+60);
      // A client timeout does not imply that its SQL work has stopped.
      await write(tx,pool,JSON.stringify([...active,{venue,id}]),null);
      return true;
    }),
    release: (id:string) => run(async tx=>{
      const active=slots.parse(await lockRow(tx,pool));
      await write(tx,pool,JSON.stringify(active.filter(a=>a.id!==id)),null);
    }),
    quota: (grant:string, venue:string) => run(async tx=>{
      const keys=[prefix+"detail:"+grant,prefix+"disclosure:"+venue];
      const counters:number[][]=[];
      for(const key of keys) counters.push(times.parse(await lockRow(tx,key)));
      const stamp=await now(tx);
      const recent=counters.map(list=>list.filter(t=>t>stamp-86400));
      if(recent.some(list=>list.length>=3)) return false;
      for(const [i,key] of keys.entries())
        await write(tx,key,JSON.stringify([...recent[i],stamp]),stamp+86400);
      return true;
    }),
    async audit(id:string,payload:string) {
      const key=prefix+"audit:"+id;
      await db.$executeRaw`INSERT INTO McpPolicyState (stateKey,payload,expiresAt)
        VALUES (${key},${payload},UNIX_TIMESTAMP()+2592000)`;
      // Bounded cleanup on an isolated control branch, in addition to scheduled purge.
      if (process.env.VERCEL_GIT_COMMIT_REF === "mcp-ar756-private") {
        await db.$executeRaw`DELETE FROM McpPolicyState WHERE expiresAt <= UNIX_TIMESTAMP()
          ORDER BY expiresAt LIMIT 50`;
      }
    },
  };
}

export type ConsentStore = Pick<ReturnType<typeof policyStore>,"insert"|"get"|"take"|"decide">;
