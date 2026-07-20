import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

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
