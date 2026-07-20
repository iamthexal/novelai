"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

const SERIF = "var(--font-serif), serif";
const SANS = "var(--font-sans), sans-serif";

export default function InviteForm({ email }: { email: string }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const supabase = createClient();
      // Returns a status rather than raising, so the server can count failed
      // attempts (a raised exception would roll the counter back).
      const { data, error } = await supabase.rpc("redeem_invite_code", {
        p_code: trimmed,
      });
      if (error) {
        setError(error.message);
        setBusy(false);
        return;
      }
      if (data === "rate_limited") {
        setError(
          "Too many incorrect codes. Wait an hour and try again, or ask for a fresh invite.",
        );
        setBusy(false);
        return;
      }
      if (data !== "ok") {
        setError("That code isn't valid, or it has already been used.");
        setBusy(false);
        return;
      }
      // Activated — reload into the archive (server re-checks membership).
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "transparent",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 400,
          background: "rgba(17, 17, 25, 0.7)",
          border: "1px solid rgba(255, 255, 255, 0.06)",
          borderRadius: 18,
          padding: 32,
          boxShadow: "0 24px 70px rgba(0, 0, 0, 0.5)",
          backdropFilter: "blur(16px) saturate(125%)",
          WebkitBackdropFilter: "blur(16px) saturate(125%)",
          animation: "modalIn .35s cubic-bezier(.2,.7,.3,1) both",
        }}
      >
        <div
          style={{
            fontFamily: SERIF,
            fontSize: 30,
            color: "#efecf9",
            textAlign: "center",
          }}
        >
          Enter your invite
        </div>
        <div
          style={{
            fontSize: 13,
            color: "#6c6987",
            marginTop: 6,
            textAlign: "center",
            lineHeight: 1.5,
          }}
        >
          Archive is invite only. Enter the code a friend shared with you to
          activate your account.
        </div>

        <form
          onSubmit={submit}
          style={{
            marginTop: 24,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <input
            className="nai-search"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Invite code"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            style={{
              width: "100%",
              background: "#181824",
              border: "1px solid #26263a",
              borderRadius: 10,
              padding: "12px 14px",
              color: "#e9e7f2",
              fontSize: 15,
              fontFamily: "var(--font-mono), monospace",
              letterSpacing: ".5px",
              outline: "none",
              textAlign: "center",
            }}
          />
          <button
            type="submit"
            disabled={busy || !code.trim()}
            className="nai-add"
            style={{
              background: "#6c5ce7",
              color: "#fff",
              border: "none",
              borderRadius: 10,
              padding: "12px 18px",
              fontSize: 14,
              fontWeight: 500,
              fontFamily: SANS,
              cursor: busy || !code.trim() ? "default" : "pointer",
              opacity: busy || !code.trim() ? 0.6 : 1,
            }}
          >
            {busy ? "Checking…" : "Activate account"}
          </button>
        </form>

        {error && (
          <div
            style={{
              marginTop: 14,
              fontSize: 12.5,
              color: "#e07a8b",
              background: "#2a1620",
              border: "1px solid #3a2030",
              borderRadius: 8,
              padding: "8px 12px",
              textAlign: "center",
            }}
          >
            {error}
          </div>
        )}

        <div
          style={{
            marginTop: 22,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 11.5,
            color: "#4f4c66",
          }}
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: 200,
            }}
            title={email}
          >
            {email}
          </span>
          <form action="/auth/signout" method="post">
            <button
              type="submit"
              style={{
                background: "none",
                border: "none",
                color: "#8b88a0",
                fontSize: 11.5,
                fontFamily: SANS,
                cursor: "pointer",
                padding: 0,
              }}
            >
              Sign out
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
