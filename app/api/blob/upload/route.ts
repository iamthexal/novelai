import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { getMember } from "@/lib/auth";

/**
 * Mints short-lived client tokens so the browser can upload straight to Vercel
 * Blob. The bytes never pass through this function — it only authorises.
 *
 * Without the membership check here anyone could upload to the store, so the
 * gate in onBeforeGenerateToken is the security boundary for the whole flow.
 *
 * Note: onUploadCompleted is intentionally a no-op. Blob calls it from its own
 * servers, which can't reach localhost, so it never fires in development. The
 * client inserts the `images` row itself once upload() resolves (protected by
 * RLS), which keeps dev and production on the same path.
 */
export async function POST(request: Request): Promise<Response> {
  const body = (await request.json()) as HandleUploadBody;

  try {
    const json = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        const member = await getMember();
        if (!member) throw new Error("Not authenticated");

        // Uploads are namespaced by user id. Enforce that the client asked for
        // its own prefix, so one member can't write into another's namespace.
        if (!pathname.startsWith(`${member.userId}/`)) {
          throw new Error("Path outside your namespace");
        }

        return {
          allowedContentTypes: [
            "image/png",
            "image/jpeg",
            "image/webp",
            "image/gif",
          ],
          // Keeps a re-uploaded filename from overwriting an existing blob, and
          // makes URLs unguessable (they're public).
          addRandomSuffix: true,
          // Blob URLs are stable, so let browsers cache them for a year. This
          // is the change that actually stops repeat visits costing egress.
          cacheControlMaxAge: 31536000,
          tokenPayload: JSON.stringify({ userId: member.userId }),
        };
      },
      onUploadCompleted: async () => {
        // Row insertion happens client-side; nothing to do here.
      },
    });

    return Response.json(json);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}
