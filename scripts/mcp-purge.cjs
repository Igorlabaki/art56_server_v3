// Schedule with the policy credential only. Never fall back to DATABASE_URL.
const { PrismaClient } = require("@prisma/client");
const url = process.env.EVENTHUB_MCP_POLICY_DATABASE_URL;
if (!url || !url.startsWith("mysql://")) throw new Error("Missing MCP policy database");
const db = new PrismaClient({ datasourceUrl: url });
async function purge() {
  for (let i = 0; i < 100; i++) {
    const count = await db.$executeRaw`DELETE FROM McpPolicyState
      WHERE expiresAt <= UNIX_TIMESTAMP() ORDER BY expiresAt LIMIT 250`;
    if (count < 250) return;
  }
  throw new Error("Purge backlog");
}
purge().catch(() => {
  console.error("MCP purge failed or backlog remains");
  process.exitCode = 1;
}).finally(() => db.$disconnect());
