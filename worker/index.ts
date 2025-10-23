// worker/index.ts
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const X_CLIENT_ID = process.env.X_CLIENT_ID!;
const X_CLIENT_SECRET = process.env.X_CLIENT_SECRET!;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !X_CLIENT_ID || !X_CLIENT_SECRET) {
  throw new Error("Missing env vars for worker");
}

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type Scheduled = {
  id: string;
  text: string;
  scheduled_time: string;
  status: "pending" | "posted" | "failed";
  retries: number;
  image_path: string | null;
};

type TokenRow = {
  user_label: string;
  access_token: string;
  refresh_token: string;
  expires_at: string;
};

const TOKEN_ENDPOINT = "https://api.twitter.com/2/oauth2/token";
const TWEET_ENDPOINT = "https://api.twitter.com/2/tweets";
const MEDIA_UPLOAD_ENDPOINT = "https://api.twitter.com/2/media/upload";

async function getToken(): Promise<TokenRow> {
  const { data, error } = await db.from("twitter_tokens").select("*").eq("user_label", "me").maybeSingle();
  if (error || !data) throw new Error("Missing twitter_tokens for 'me'. Run OAuth connect.");
  return data as TokenRow;
}
async function saveToken(token: TokenRow) {
  const { error } = await db
  .from("twitter_tokens")
  .update({
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: token.expires_at,
    updated_at: new Date().toISOString(),
  })
  .eq("user_label", "me");
  if (error) throw error;
}
async function refreshIfNeeded(token: TokenRow): Promise<TokenRow> {
  const soon = Date.now() + 2 * 60 * 1000;
  const exp = new Date(token.expires_at).getTime();
  if (exp > soon) return token;
  return await refreshToken(token);
}
async function refreshToken(token: TokenRow): Promise<TokenRow> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
    client_id: X_CLIENT_ID,
  });
  const resp = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${X_CLIENT_ID}:${X_CLIENT_SECRET}`).toString("base64"),
    },
    body,
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(`Token refresh failed: ${resp.status} ${JSON.stringify(json)}`);
  return {
    user_label: "me",
    access_token: (json as any).access_token,
    refresh_token: (json as any).refresh_token ?? token.refresh_token,
    expires_at: new Date(Date.now() + ((json as any).expires_in ?? 3600) * 1000).toISOString(),
  };
}

async function fetchDue(): Promise<Scheduled[]> {
  const { data, error } = await db
    .from("scheduled_posts")
    .select("*")
    .eq("status", "pending")
    .lte("scheduled_time", new Date().toISOString())
    .order("scheduled_time", { ascending: true })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as Scheduled[];
}

async function markPosted(id: string) {
  await db.from("scheduled_posts").update({ status: "posted", posted_at: new Date().toISOString() }).eq("id", id);
}
async function markFailed(id: string, reason: string) {
  await db
    .from("scheduled_posts")
    .update({ status: "failed", fail_reason: reason.slice(0, 500), posted_at: null })
    .eq("id", id);
}
async function incrementRetries(id: string) {
  const { data } = await db.from("scheduled_posts").select("retries").eq("id", id).maybeSingle();
  const next = ((data as any)?.retries ?? 0) + 1;
  await db.from("scheduled_posts").update({ retries: next }).eq("id", id);
}

/** Get a short-lived URL for the stored file */
async function getSignedUrl(path: string): Promise<string> {
  const { data, error } = await db.storage.from("scheduled-images").createSignedUrl(path, 600);
  if (error || !data?.signedUrl) throw new Error("failed to sign image url");
  return data.signedUrl;
}

async function fetchImage(url: string): Promise<{ buf: Buffer; mime: string }> {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error(`image download failed: ${r.status}`);
  const mime = r.headers.get("content-type") || "";
  if (!/^image\/(jpeg|png|webp|gif)$/i.test(mime)) throw new Error(`unsupported image type: ${mime}`);
  const len = Number(r.headers.get("content-length") || "0");
  if (len && len > 6 * 1024 * 1024) throw new Error("image too large (>6MB)");
  const arr = new Uint8Array(await r.arrayBuffer());
  return { buf: Buffer.from(arr), mime };
}

async function uploadImageV2(accessToken: string, data: Buffer, mime: string): Promise<string> {
  const form = new FormData();
  // @ts-ignore
  form.append("media", new Blob([data], { type: mime }), "image");
  form.append("media_category", "tweet_image");
  const resp = await fetch("https://api.twitter.com/2/media/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` } as any,
    body: form as any,
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(`media upload failed: ${resp.status} ${JSON.stringify(json)}`);
  const mediaId =
  (json as any).data?.id ||                 // ✅ primary for v2
  (json as any).data?.media_id ||           // fallback
  (json as any).media_id ||
  (json as any).media_id_string;
  if (!mediaId) throw new Error(`media_id not returned: ${JSON.stringify(json)}`);
  return String(mediaId);
}

async function postTweet(accessToken: string, text: string, mediaId?: string): Promise<{ id: string }> {
  const payload: any = { text };
  if (mediaId) payload.media = { media_ids: [mediaId] };

  const resp = await fetch("https://api.twitter.com/2/tweets", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify(payload),
  });

  const json = await resp.json();

  if (!resp.ok) {
    console.error("[tweets] payload:", payload);
    console.error("[tweets] response:", JSON.stringify(json, null, 2));
    throw new Error(`Tweet post failed: ${resp.status}`);
  }
  return { id: (json as any).data?.id };
}


async function runOnce() {
  console.log(`[worker] tick ${new Date().toISOString()}`);
  let token = await getToken();
  token = await refreshIfNeeded(token);
  await saveToken(token);

  const due = await fetchDue();
  if (due.length === 0) {
    console.log("[worker] no due posts");
    return;
  }

  for (const row of due) {
    try {
      console.log(`[worker] posting ${row.id} scheduled at ${row.scheduled_time}`);
      let mediaId: string | undefined;

      if (row.image_path) {
        const signed = await getSignedUrl(row.image_path);
        const { buf, mime } = await fetchImage(signed);
        try {
          mediaId = await uploadImageV2(token.access_token, buf, mime);
        } catch (e: any) {
          if (/401|Unauthorized|invalid|expired/i.test(e?.message || "")) {
            console.warn("[worker] token invalid during media upload; refreshing...");
            token = await refreshToken(token); await saveToken(token);
            mediaId = await uploadImageV2(token.access_token, buf, mime);
          } else {
            throw e;
          }
        }
      }

      try {
        await postTweet(token.access_token, row.text, mediaId);
      } catch (err: any) {
        if (/401|Unauthorized|invalid|expired/i.test(err?.message || "")) {
          console.warn("[worker] token invalid during post; refreshing...");
          token = await refreshToken(token); await saveToken(token);
          await postTweet(token.access_token, row.text, mediaId);
        } else { throw err; }
      }

      await markPosted(row.id);
      console.log(`[worker] posted ${row.id}`);
    } catch (err: any) {
      console.error(`[worker] failed ${row.id}:`, err?.message);
      await incrementRetries(row.id);
      const { data } = await db.from("scheduled_posts").select("retries").eq("id", row.id).maybeSingle();
      const retries = (data as any)?.retries ?? 0;
      if (retries >= 5) {
        await markFailed(row.id, err?.message || "unknown error");
        console.error(`[worker] giving up after ${retries} retries for ${row.id}`);
      }
    }
  }
}

runOnce().catch((e) => { console.error(e); process.exit(1); });
