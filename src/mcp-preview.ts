// Standalone preview only. Never promote this entry point to production.
import express from "express";
import { mcpRouter } from "./mcp/runtime";
const app = express();
app.disable("x-powered-by");
const host = process.env.VERCEL_BRANCH_URL;
const enabled = !!host && process.env.VERCEL_ENV === "preview" &&
  process.env.VERCEL_GIT_COMMIT_REF === "mcp-ar756-private" &&
  process.env.EVENTHUB_MCP_PRIVATE_ENABLED === "true";
app.use((req,res,next) => {
  res.set("Cache-Control","no-store");
  if (!enabled || req.get("host") !== host) return void res.sendStatus(404);
  next();
});
if (enabled && process.env.EVENTHUB_MCP_ENABLED === "true" &&
    process.env.EVENTHUB_MCP_RESOURCE_URL === "https://" + host + "/mcp/v1" &&
    process.env.EVENTHUB_MCP_OAUTH_PROVIDER === "auth0") {
  app.use(mcpRouter());
}
app.use((_req,res)=>{res.sendStatus(404);});
export default app;
