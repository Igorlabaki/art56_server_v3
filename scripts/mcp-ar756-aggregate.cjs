// Run exclusively through an authorized PlanetScale reader tunnel. No record-level results.
const { PrismaClient } = require("@prisma/client");
async function check() {
  const endpoint = new URL(process.env.MCP_PILOT_TEMP_URL);
  if (
    !["localhost", "127.0.0.1"].includes(endpoint.hostname) ||
    endpoint.protocol !== "mysql:" ||
    endpoint.pathname !== "/ar756"
  )
    throw Error();
  const reader = new PrismaClient({ datasourceUrl: endpoint.href, log: [] });
  try {
    const results = await reader.$queryRaw`
 SELECT COUNT(*) AS proposals,
 SUM(CASE WHEN p.approved=1 THEN 1 ELSE 0 END) AS closed,
 SUM(CASE WHEN p.approved=0 THEN 1 ELSE 0 END) AS unapproved,
 SUM(p.totalAmount) AS quotedRaw,
 SUM(CASE WHEN p.approved=1 THEN p.totalAmount ELSE 0 END) AS contractedRaw,
 ROUND(SUM(p.totalAmount)*100) AS quoted,
 ROUND(SUM(CASE WHEN p.approved=1 THEN p.totalAmount ELSE 0 END)*100) AS contracted,
 ROUND(AVG(p.totalAmount)*100) AS ticket,
 ROUND(AVG(CASE WHEN p.approved=1 THEN p.totalAmount END)*100) AS approvedTicket,
 ROUND(AVG(CASE WHEN p.approved=1 THEN 1.0E0 ELSE 0.0E0 END),8) AS conversion,
 UTC_TIMESTAMP() AS observed
 FROM proposal p JOIN venue v ON v.id=p.venueId
 WHERE v.name='AR756' AND p.startDate>='2026-01-01' AND p.startDate<'2027-01-01'
 HAVING COUNT(DISTINCT v.id)=1 AND SUM(p.approved=1)>=5 AND SUM(p.approved=0)>=5`;
    if (results.length !== 1) throw Error("coverage");
    const output = {};
    for (const field of [
      "proposals",
      "closed",
      "unapproved",
      "quotedRaw",
      "contractedRaw",
      "quoted",
      "contracted",
      "ticket",
      "approvedTicket",
      "conversion",
    ]) {
      const value = Number(results[0][field]);
      if (!Number.isFinite(value)) throw Error();
      output[field] = value;
    }
    console.log("MCP_AGGREGATE", JSON.stringify(output), new Date(results[0].observed).toISOString());
  } finally {
    await reader.$disconnect();
  }
}
check().catch((e) => {
  console.error(
    "MCP_CHECK_FAILED",
    e.message === "coverage" ? "coverage" : /^P\d{4}$/.test(e.code) ? e.code : e.name,
  );
  process.exitCode = 1;
});
