import { notFound } from "next/navigation";
import { requireMember } from "@/lib/auth";
import { pathToScope } from "@/lib/scope";
import Archive from "@/app/Archive";

// Optional catch-all: renders the archive for every date view.
//   /                     -> all images
//   /y/2026               -> a year
//   /y/2026/7             -> a month (1-based in the URL)
//   /y/2026/7/15          -> a day
// More specific routes (/login, /invite, /auth/*) take precedence.
export default async function Page({
  params,
}: {
  params: Promise<{ path?: string[] }>;
}) {
  const { path } = await params;
  const scope = pathToScope(path ?? []);
  if (scope === null) notFound();

  const { userId, userEmail } = await requireMember();
  return <Archive userId={userId} userEmail={userEmail} />;
}
