// app/(routes)/schedule/page.tsx
"use client";
import { useState, DragEvent } from "react";

export default function Page() {
  const [text, setText] = useState("");
  const [when, setWhen] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) setFile(f);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setMsg(null);
    try {
      if (!when) throw new Error("Pick a date & time");
      const tzOffsetMinutes = new Date().getTimezoneOffset();

      const fd = new FormData();
      fd.append("text", text);
      fd.append("whenLocal", when.slice(0, 16));
      fd.append("tzOffsetMinutes", String(tzOffsetMinutes));
      if (file) fd.append("image", file);

      const res = await fetch("/api/schedule", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to schedule");
      setText(""); setWhen(""); setFile(null);
      setMsg("✅ Scheduled! It will post at your chosen time.");
    } catch (err: any) {
      setMsg(`❌ ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  }

  const remaining = 280 - text.length;

  return (
    <main style={{ minHeight: "100vh", fontFamily: "system-ui, sans-serif", background: "#f6f7f9", color: "#111" }}>
      <div style={{ maxWidth: 640, margin: "0 auto", padding: "40px 16px" }}>
        <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 16 }}>Schedule a Tweet</h1>

        <form onSubmit={onSubmit} style={{ background: "#fff", padding: 16, borderRadius: 12, boxShadow: "0 1px 4px rgba(0,0,0,0.08)" }}>
          <div style={{ marginBottom: 12 }}>
            <label style={{ display: "block", fontSize: 14, fontWeight: 600, marginBottom: 6 }}>Text (max 280)</label>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, 280))}
              rows={5}
              style={{ width: "100%", border: "1px solid #d0d7de", borderRadius: 8, padding: 8 }}
              placeholder="What's happening?"
              required
            />
            <div style={{ fontSize: 12, color: "#6b7280", marginTop: 4 }}>{remaining} characters left</div>
          </div>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            style={{
              marginBottom: 12,
              padding: 16,
              border: "2px dashed " + (dragOver ? "#111" : "#cbd5e1"),
              borderRadius: 10,
              background: dragOver ? "#f3f4f6" : "#fff"
            }}
          >
            <div style={{ marginBottom: 8, fontSize: 14, fontWeight: 600 }}>Image (optional)</div>
            <p style={{ fontSize: 12, color: "#6b7280", marginBottom: 8 }}>
              Drag & drop a file here, or choose one below. jpg/png/webp/gif ≤ ~6 MB
            </p>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {file && <div style={{ fontSize: 12, marginTop: 6 }}>Selected: <b>{file.name}</b></div>}
          </div>

          <div style={{ marginBottom: 12 }}>
            <label style={{ display: "block", fontSize: 14, fontWeight: 600, marginBottom: 6 }}>When (your local time)</label>
            <input
              type="datetime-local"
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              style={{ width: "100%", border: "1px solid #d0d7de", borderRadius: 8, padding: 8 }}
              required
            />
          </div>

          <button type="submit" disabled={submitting}
            style={{ background: "#111", color: "#fff", padding: "10px 14px", borderRadius: 8, border: "none", cursor: "pointer", opacity: submitting ? 0.6 : 1 }}>
            {submitting ? "Scheduling..." : "Schedule Tweet"}
          </button>
          {msg && <p style={{ marginTop: 10, fontSize: 14 }}>{msg}</p>}
        </form>
        <p style={{ fontSize: 12, color: "#6b7280", marginTop: 16 }}>
          Files are uploaded privately to Supabase Storage; the worker fetches a signed URL at post time.
        </p>
      </div>
    </main>
  );
}
