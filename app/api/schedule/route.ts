// app/api/schedule/route.ts
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("Missing Supabase env vars (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)");
}
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function localNaiveToUTC(local: string, tzOffsetMinutes: number): string {
  const [datePart, timePart] = local.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  const utcMs = Date.UTC(y, m - 1, d, hh, mm) + tzOffsetMinutes * 60 * 1000;
  return new Date(utcMs).toISOString();
}

export async function POST(req: Request) {
  try {
    const form = await req.formData();

    const text = String(form.get("text") || "").trim();
    const whenLocal = String(form.get("whenLocal") || "");
    const tzOffsetMinutes = Number(form.get("tzOffsetMinutes") || NaN);
    const image = form.get("image") as File | null;

    if (!text || text.length > 280) {
      return NextResponse.json({ error: "Text is required and must be ≤ 280 chars." }, { status: 400 });
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(whenLocal) || !Number.isInteger(tzOffsetMinutes)) {
      return NextResponse.json({ error: "Invalid datetime." }, { status: 400 });
    }

    let image_path: string | null = null;

    if (image && image.size > 0) {
      const mime = image.type || "";
      if (!/^image\/(jpeg|png|webp|gif)$/i.test(mime)) {
        return NextResponse.json({ error: `Unsupported image type: ${mime}` }, { status: 400 });
      }
      if (image.size > 6 * 1024 * 1024) {
        return NextResponse.json({ error: "Image too large (>6MB)" }, { status: 400 });
      }

      const arrayBuf = await image.arrayBuffer();
      const buf = Buffer.from(arrayBuf);

      const ext = mime.split("/")[1] || "jpg";
      const filename = `${cryptoRandom()}-${Date.now()}.${ext}`;
      const path = filename; // keep flat in bucket

      const { error: upErr } = await supabase
        .storage
        .from("scheduled-images")
        .upload(path, buf, { contentType: mime, upsert: false });

      if (upErr) {
        console.error("Storage upload error:", upErr);
        return NextResponse.json({ error: "Failed to upload image." }, { status: 500 });
      }

      image_path = path;
    }

    const scheduledUtcISO = localNaiveToUTC(whenLocal, tzOffsetMinutes);
    const scheduledTime = new Date(scheduledUtcISO);
    if (scheduledTime.getTime() <= Date.now()) {
      return NextResponse.json({ error: "Time must be in the future." }, { status: 400 });
    }

    const { error } = await supabase.from("scheduled_posts").insert({
      text,
      scheduled_time: scheduledTime.toISOString(),
      status: "pending",
      image_path,
    });

    if (error) {
      console.error("Supabase insert error:", error);
      return NextResponse.json({ error: "Database error." }, { status: 500 });
    }

    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (err: any) {
    console.error(err);
    return NextResponse.json({ error: err?.message || "Invalid request." }, { status: 400 });
  }
}

function cryptoRandom(len = 8) {
  // simple random string
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
}
