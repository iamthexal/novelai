"use client";

import { useState } from "react";
import type { Provider } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";

const SERIF = "var(--font-serif), serif";
const SANS = "var(--font-sans), sans-serif";

export default function LoginButtons({
  configured,
  error,
}: {
  configured: boolean;
  error?: string;
}) {
  const [busy, setBusy] = useState<Provider | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);

  const signIn = async (provider: Provider) => {
    setOauthError(null);
    setBusy(provider);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      });
      if (error) {
        setOauthError(error.message);
        setBusy(null);
      }
      // On success the browser is redirected to the provider.
    } catch (e) {
      setOauthError(e instanceof Error ? e.message : "Sign-in failed");
      setBusy(null);
    }
  };

  const shownError =
    oauthError ?? (error === "auth" ? "Sign-in failed. Please try again." : null);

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
          maxWidth: 380,
          background: "rgba(17, 17, 25, 0.7)",
          border: "1px solid rgba(255, 255, 255, 0.06)",
          borderRadius: 18,
          padding: 32,
          textAlign: "center",
          boxShadow: "0 24px 70px rgba(0, 0, 0, 0.5)",
          backdropFilter: "blur(16px) saturate(125%)",
          WebkitBackdropFilter: "blur(16px) saturate(125%)",
          animation: "modalIn .35s cubic-bezier(.2,.7,.3,1) both",
        }}
      >
        <div
          style={{
            fontFamily: SERIF,
            fontSize: 34,
            color: "#efecf9",
            letterSpacing: ".3px",
          }}
        >
          Archive
        </div>
        <div style={{ fontSize: 13, color: "#6c6987", marginTop: 6 }}>
          A private home for your NovelAI generations
        </div>

        {configured ? (
          <>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 10,
                marginTop: 28,
              }}
            >
              <button
                onClick={() => signIn("google")}
                disabled={busy !== null}
                className="nai-add"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 10,
                  background: "#6c5ce7",
                  color: "#fff",
                  border: "none",
                  borderRadius: 10,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 500,
                  fontFamily: SANS,
                  cursor: busy ? "default" : "pointer",
                  opacity: busy ? 0.6 : 1,
                }}
              >
                {busy === "google" ? "Redirecting…" : "Continue with Google"}
              </button>
            </div>

            {shownError && (
              <div
                style={{
                  marginTop: 16,
                  fontSize: 12.5,
                  color: "#e07a8b",
                  background: "#2a1620",
                  border: "1px solid #3a2030",
                  borderRadius: 8,
                  padding: "8px 12px",
                }}
              >
                {shownError}
              </div>
            )}

            <div
              style={{
                marginTop: 22,
                fontSize: 11.5,
                color: "#4f4c66",
                lineHeight: 1.5,
              }}
            >
              Invite only. After signing in you&apos;ll enter your invite code.
            </div>
          </>
        ) : (
          <div
            style={{
              marginTop: 24,
              fontSize: 13,
              color: "#a5a1bd",
              lineHeight: 1.6,
              textAlign: "left",
              background: "#181824",
              border: "1px solid #26263a",
              borderRadius: 10,
              padding: 16,
            }}
          >
            Supabase isn&apos;t configured yet. Add{" "}
            <code style={{ color: "#b3a1ff" }}>NEXT_PUBLIC_SUPABASE_URL</code>{" "}
            and{" "}
            <code style={{ color: "#b3a1ff" }}>
              NEXT_PUBLIC_SUPABASE_ANON_KEY
            </code>{" "}
            to your <code style={{ color: "#b3a1ff" }}>.env.local</code> (see{" "}
            <code style={{ color: "#b3a1ff" }}>.env.example</code>) and restart
            the dev server.
          </div>
        )}
      </div>
    </div>
  );
}
