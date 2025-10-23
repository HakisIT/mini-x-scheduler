// scripts/x-oauth-connect.ts
/**
 * One-time OAuth 2.0 (PKCE) connection script to obtain tokens and store in Supabase.
 * Usage: npm run oauth:connect
 */
import http from "node:http";
import crypto from "node:crypto";
import { URLSearchParams } from "node:url";
import { exec } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const X_CLIENT_ID = process.env.X_CLIENT_ID!;
const X_CLIENT_SECRET = process.env.X_CLIENT_SECRET!;
const X_REDIRECT_URI = process.env.X_REDIRECT_URI!; // e.g. http://localhost:8787/callback

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !X_CLIENT_ID || !X_CLIENT_SECRET || !X_REDIRECT_URI) {
  console.error("Missing required env vars.");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function base64url(input: Buffer) {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function main() {
  const state = base64url(crypto.randomBytes(16));
  const code_verifier = base64url(crypto.randomBytes(32));
  const code_challenge = base64url(crypto.createHash("sha256").update(code_verifier).digest());

  const authorizeUrl = new URL("https://twitter.com/i/oauth2/authorize");
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", X_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", X_REDIRECT_URI);
  authorizeUrl.searchParams.set(
  "scope",
  "tweet.read tweet.write users.read offline.access media.write"
);
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", code_challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");

  console.log("\nOpen this URL to authorize:");
  console.log(authorizeUrl.toString(), "\n");

  try {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  exec(`${cmd} "${authorizeUrl.toString()}"`);
} catch {}


  const server = http.createServer(async (req, res) => {
    if (!req.url) return;
    const url = new URL(req.url, X_REDIRECT_URI);
    if (url.pathname !== "/callback") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const incomingState = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    if (!code || incomingState !== state) {
      res.writeHead(400);
      res.end("Invalid state or missing code");
      return;
    }

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: X_REDIRECT_URI,
      client_id: X_CLIENT_ID,
      code_verifier,
    });

    const tokenResp = await fetch("https://api.twitter.com/2/oauth2/token", {
      
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + Buffer.from(`${X_CLIENT_ID}:${X_CLIENT_SECRET}`).toString("base64"),
      },
      body,
    });

    const tokenJson = await tokenResp.json();
    if (!tokenResp.ok) {
      console.error("Token exchange failed:", tokenJson);
      res.writeHead(500);
      res.end("Token exchange failed; check console.");
      console.log("granted scopes:", (tokenResp as any).scope);
      server.close();
      return;
    }

    const { access_token, refresh_token, expires_in } = tokenJson as any;
    const expires_at = new Date(Date.now() + (expires_in ?? 3600) * 1000).toISOString();

    const { error } = await supabase.from("twitter_tokens").upsert(
      {
        user_label: "me",
        access_token,
        refresh_token,
        expires_at,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_label" }
    );

    if (error) {
      console.error("Supabase upsert error:", error);
      res.writeHead(500);
      res.end("Failed to save tokens.");
    } else {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("✅ Connected! Tokens saved as 'me'. You can close this window.");
      console.log("Saved tokens for 'me'.");
    }
    server.close();
  });

  const port = Number(new URL(X_REDIRECT_URI).port || 8787);
  server.listen(port, () => console.log(`Listening on ${X_REDIRECT_URI} for callback...`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
