import type { PrismaClient } from "@prisma/client";
import { policyStore } from "./policy-store";

// Local SQL harness only. SQLite serializes writers and cannot prove InnoDB row locking.
export function testStore() {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  let stamp = Math.floor(Date.now()/1000);
  db.function("UNIX_TIMESTAMP", () => stamp);
  db.exec("CREATE TABLE McpPolicyState(stateKey TEXT PRIMARY KEY,payload TEXT NOT NULL,expiresAt INTEGER)");
  function query(read:boolean) {
    return async (input:TemplateStringsArray | {sql:string;values:unknown[]}, ...args:unknown[]) => {
      const sql = "sql" in input ? input.sql : input.join("?");
      const params = "sql" in input ? input.values : args;
      const statement = db.prepare(sql.replace("FOR UPDATE","")
        .replace("ON DUPLICATE KEY UPDATE","ON CONFLICT(stateKey) DO UPDATE SET"));
      return read ? statement.all(...params) : statement.run(...params).changes;
    };
  }
  let queue = Promise.resolve();
  const adapter = {
    $executeRaw: query(false), $queryRaw: query(true),
    $transaction(fn:(tx:unknown)=>Promise<unknown>) {
      const result = queue.then(async ()=>{
        db.exec("BEGIN IMMEDIATE");
        try {
          const value = await fn(adapter);
          db.exec("COMMIT");
          return value;
        } catch(error) {
          db.exec("ROLLBACK");
          throw error;
        }
      });
      queue = result.then(()=>{},()=>{});
      return result;
    },
  } as unknown as PrismaClient;
  return { store:policyStore(adapter,"p/"), db, stamp, advance:(seconds:number)=>{stamp+=seconds;} };
}
