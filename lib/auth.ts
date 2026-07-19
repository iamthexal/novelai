import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

/**
 * Membership check that reports failure instead of redirecting. Route handlers
 * need this: a redirect is meaningless as an answer to a fetch() from the
 * browser, and they have to return a real status code.
 *
 * Returns null when the caller is signed out or not yet an activated member.
 */
export async function getMember(): Promise<{
  userId: string;
  userEmail: string;
} | null> {
  if (!isSupabaseConfigured) return null;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile) return null;

  return { userId: user.id, userEmail: user.email ?? "" };
}

/**
 * Server-side gate for member-only pages. Redirects to /login when signed out
 * and /invite when signed in but not yet activated. Returns the member's
 * identity otherwise.
 */
export async function requireMember(): Promise<{
  userId: string;
  userEmail: string;
}> {
  if (!isSupabaseConfigured) redirect("/login");

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile) redirect("/invite");

  return { userId: user.id, userEmail: user.email ?? "" };
}
