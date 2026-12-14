import { randomBytes } from "node:crypto";
import axios from "axios";
import { Router } from "express";
import { sign, verify } from "jsonwebtoken";
import { z } from "zod";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { AuthenticatedRequest } from "../types/authenticated-request";

const router = Router();
const stateCookie = "eventhub_instagram_pilot";
const cookieOptions = { secure: true, httpOnly: true, sameSite: "lax" as const, path: "/integrations/instagram/callback" };
const graphBaseUrl = "https://graph.facebook.com/v27.0";
const pilotVenueId = "8159e209-0057-4df3-ae72-855363c3b84e";

function config() {
  const { INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_CONFIG_ID, INSTAGRAM_REDIRECT_URI, INSTAGRAM_PILOT_USER_ID, JWT_SECRET_KEY } = process.env;
  if (!INSTAGRAM_APP_ID || !INSTAGRAM_APP_SECRET || !INSTAGRAM_CONFIG_ID || !INSTAGRAM_REDIRECT_URI || !INSTAGRAM_PILOT_USER_ID || !JWT_SECRET_KEY) return null;
  return { appId: INSTAGRAM_APP_ID, secret: INSTAGRAM_APP_SECRET, configId: INSTAGRAM_CONFIG_ID, redirectUri: INSTAGRAM_REDIRECT_URI, userId: INSTAGRAM_PILOT_USER_ID, key: JWT_SECRET_KEY };
}

router.use((_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  next();
});

router.get("/pilot/access", ensureAuthenticate, (req, res) => {
  const settings = config();
  res.json({ enabled: settings?.userId === (req as AuthenticatedRequest).user.id && req.query.venueId === pilotVenueId });
});

router.post("/pilot/connect", ensureAuthenticate, (req, res) => {
  const settings = config();
  if (!settings || (req as AuthenticatedRequest).user.id !== settings.userId || req.body?.venueId !== pilotVenueId) {
    res.sendStatus(404);
    return;
  }

  const ticket = sign({}, settings.key, {
    algorithm: "HS256", audience: "instagram-pilot-launch", subject: settings.userId, expiresIn: "60s",
  });
  res.json({ ticket, launchUrl: new URL("/integrations/instagram/pilot/launch", settings.redirectUri).toString() });
});

router.post("/pilot/launch", (req, res) => {
  const settings = config();
  if (!settings || typeof req.body?.ticket !== "string") {
    res.sendStatus(400);
    return;
  }
  try {
    verify(req.body.ticket, settings.key, {
      algorithms: ["HS256"], audience: "instagram-pilot-launch", subject: settings.userId,
    });
  } catch {
    res.sendStatus(400);
    return;
  }

  const nonce = randomBytes(32).toString("hex");
  const state = sign({ nonce, sub: settings.userId }, settings.key, {
    algorithm: "HS256",
    audience: "instagram-pilot",
    expiresIn: "10m",
  });
  const url = new URL("https://www.facebook.com/dialog/oauth");
  url.search = new URLSearchParams({
    client_id: settings.appId,
    redirect_uri: settings.redirectUri,
    response_type: "code",
    config_id: settings.configId,
    prompt: "login",
    state,
  }).toString();
  res.cookie(stateCookie, nonce, { ...cookieOptions, maxAge: 600_000 });
  res.redirect(303, url.toString());
});

router.get("/callback", async (req, res) => {
  const settings = config();
  const { code, state, error } = req.query;
  if (typeof state !== "string" || (typeof code !== "string" && typeof error !== "string")) {
    res.status(400).json({ status: "invalid_callback" });
    return;
  }
  if (!settings) {
    res.status(503).json({ status: "pilot_unavailable" });
    return;
  }

  try {
    const attempt = z.object({ nonce: z.string() }).parse(verify(state, settings.key, {
      algorithms: ["HS256"],
      audience: "instagram-pilot",
      subject: settings.userId,
    }));
    if (!(req.get("cookie") ?? "").split(";").some(cookie => cookie.trim() === `${stateCookie}=${attempt.nonce}`)) {
      res.status(400).json({ status: "invalid_state" });
      return;
    }
  } catch {
    res.status(400).json({ status: "invalid_state" });
    return;
  }

  res.clearCookie(stateCookie, cookieOptions);
  if (error || typeof code !== "string") {
    res.status(400).json({ status: "authorization_declined" });
    return;
  }

  try {
    const options = { timeout: 10_000, maxRedirects: 0 };
    const tokenResponse = await axios.get(graphBaseUrl + "/oauth/access_token", {
      ...options,
      params: {
        client_id: settings.appId,
        client_secret: settings.secret,
        redirect_uri: settings.redirectUri,
        code,
      },
    });
    const { access_token } = z.object({ access_token: z.string().min(1) }).parse(tokenResponse.data);
    const graph = axios.create({
      ...options,
      baseURL: graphBaseUrl,
      headers: { Authorization: `Bearer ${access_token}` },
    });
    const assigned = await graph.get("/me/assigned_instagram_accounts", {
      params: { fields: "id,username", limit: 100 },
    });
    const { data: accounts } = z.object({
      data: z.array(z.object({ id: z.string().regex(/^\d+$/), username: z.string() })),
    }).parse(assigned.data);
    const account = accounts.find(({ username }) => username.toLowerCase() === "ar756");
    if (!account) {
      res.status(403).json({ status: "wrong_pilot_account" });
      return;
    }

    const insights = await graph.get(`/${account.id}/insights`, {
      params: { metric: "reach", period: "day", metric_type: "time_series" },
    });
    const { data } = z.object({ data: z.array(z.unknown()) }).parse(insights.data);
    res.json({ status: "pilot_test_complete", username: account.username, reach: data });
  } catch {
    res.status(502).json({ status: "instagram_request_failed" });
  }
});

export const integrationsInstagramRoutes = router;
