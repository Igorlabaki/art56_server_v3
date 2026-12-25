import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { policyStore } from "./policy-store";

// Opt-in, pre-migrated disposable MySQL only. Never derive this URL from the app database.
const url = process.env.EVENTHUB_MCP_TEST_MYSQL_URL;
it.skipIf(!url)("serializes competing workers on a disposable MySQL primary", async () => {
  const target = new URL(url!);
  if (target.protocol !== "mysql:" || target.hostname !== "127.0.0.1" ||
      target.pathname !== "/eventhub_mcp_test" || target.search || target.hash)
    throw new Error("Only local eventhub_mcp_test is allowed");
  const a = new PrismaClient({ datasourceUrl: url });
  const b = new PrismaClient({ datasourceUrl: url });
  const prefix = "test:" + randomUUID() + ":";
  const left = policyStore(a, prefix), right = policyStore(b, prefix);
  const ticket = prefix+"pending";
  try {
    await left.insert(ticket,"request",Math.floor(Date.now()/1000)+120);
    const decision = {pending:ticket, expected:"request", consent:prefix+"grant",
      decision:prefix+"result", action:"allow" as const, grant:"g", answer:"ok",
      until:Math.floor(Date.now()/1000)+300};
    const results=await Promise.all([left.decide(decision),right.decide(decision)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await right.get(decision.consent)).toBe("g");
    const values=await Promise.all([left.take(decision.decision),right.take(decision.decision)]);
    expect(values.filter(Boolean)).toEqual(["ok"]);
    expect(await left.acquire("g","v","1")).toBe(true);
    const attempts=await Promise.all([left.acquire("g","v","2"),right.acquire("g","v","3")]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    await left.release("1");
    expect(await right.acquire("g","v","4")).toBe(true);
    await left.quota("g","v");
    await right.quota("h","v");
    const quota=await Promise.all([left.quota("i","v"),right.quota("j","v")]);
    expect(quota.filter(Boolean)).toHaveLength(1);
  } finally {
    try {
      await a.$executeRaw`DELETE FROM McpPolicyState WHERE stateKey LIKE ${prefix+"%"}`;
    } finally { await Promise.all([a.$disconnect(),b.$disconnect()]); }
  }
},20000);
