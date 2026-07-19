import { del } from "@vercel/blob";
import { getMember } from "@/lib/auth";

/** Blobs deleted per del() call, to stay clear of the API's rate limits. */
const DELETE_CHUNK = 100;

/**
 * Deletes Blob files. Deleting needs BLOB_READ_WRITE_TOKEN, which can't ship to
 * the browser, so this has to run server-side.
 *
 * Ownership is enforced by pathname prefix: every blob is uploaded under
 * "<userId>/…" and /api/blob/upload refuses to mint a token for any other
 * prefix, so a blob under your prefix is necessarily yours. That check also
 * covers orphans — a file whose `images` row failed to insert has no row to
 * verify against, but it still lives under the uploader's prefix.
 *
 * The `images` rows themselves are deleted by the client, where RLS enforces
 * ownership independently.
 */
export async function POST(request: Request): Promise<Response> {
  const member = await getMember();
  if (!member) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }

  let urls: unknown;
  try {
    ({ urls } = (await request.json()) as { urls?: unknown });
  } catch {
    return Response.json({ error: "Invalid body" }, { status: 400 });
  }
  if (!Array.isArray(urls) || urls.some((u) => typeof u !== "string")) {
    return Response.json({ error: "Expected urls: string[]" }, { status: 400 });
  }
  if (!urls.length) return Response.json({ deleted: 0 });

  const prefix = `${member.userId}/`;
  const mine: string[] = [];
  for (const url of urls as string[]) {
    let pathname: string;
    try {
      pathname = new URL(url).pathname.replace(/^\/+/, "");
    } catch {
      return Response.json({ error: "Malformed blob URL" }, { status: 400 });
    }
    if (!pathname.startsWith(prefix)) {
      return Response.json(
        { error: "Refusing to delete a file outside your namespace" },
        { status: 403 },
      );
    }
    mine.push(url);
  }

  try {
    for (let i = 0; i < mine.length; i += DELETE_CHUNK) {
      await del(mine.slice(i, i + DELETE_CHUNK));
    }
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Blob delete failed" },
      { status: 500 },
    );
  }

  return Response.json({ deleted: mine.length });
}
