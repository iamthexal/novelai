// Vercel Blob provider.
//
// Uploads go browser -> Blob directly using a short-lived client token minted
// by /api/blob/upload, so the file bytes never pass through a serverless
// function (function bandwidth is metered too).
//
// Blobs are stored with `access: "public"` and a long cache lifetime. That is
// deliberate and it is the whole point of the migration: the URL is stable, so
// the browser caches the image and a repeat visit costs no egress at all. The
// tradeoff is that anyone holding the URL can view the image without signing
// in — the path carries a random suffix plus the store's own random prefix, so
// URLs are unguessable, but they are not time-limited the way the old Supabase
// signed URLs were.

import { upload as blobUpload } from "@vercel/blob/client";
import type { Locator, UploadResult } from "./types";

/** Route that authenticates the uploader and mints the client token. */
const UPLOAD_ROUTE = "/api/blob/upload";
/** Route that verifies ownership and deletes blobs server-side. */
const DELETE_ROUTE = "/api/blob/delete";

export async function upload(opts: {
  userId: string;
  id: string;
  file: File;
  thumb: Blob | null;
  ext: string;
}): Promise<UploadResult> {
  const full = await blobUpload(
    `${opts.userId}/${opts.id}.${opts.ext}`,
    opts.file,
    {
      access: "public",
      handleUploadUrl: UPLOAD_ROUTE,
      contentType: opts.file.type || "image/png",
    },
  );

  let thumbLocator: Locator | null = null;
  if (opts.thumb) {
    try {
      const thumb = await blobUpload(
        `${opts.userId}/${opts.id}.thumb.webp`,
        opts.thumb,
        {
          access: "public",
          handleUploadUrl: UPLOAD_ROUTE,
          contentType: "image/webp",
        },
      );
      thumbLocator = thumb.url;
    } catch {
      // Losing the thumbnail only costs bandwidth; the grid falls back to the
      // full image rather than failing the upload.
    }
  }

  return { locator: full.url, thumbLocator };
}

/**
 * Delete blobs by URL. The server re-checks that each URL sits under the
 * caller's own "<userId>/" prefix, so this can't be used to delete another
 * member's files.
 */
export async function remove(urls: Locator[]) {
  if (!urls.length) return;
  const res = await fetch(DELETE_ROUTE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error || "Failed to delete files");
  }
}

/**
 * Blob locators are already public URLs, so resolution is the identity — no
 * request, no expiry, no cache busting.
 */
export function resolveUrls(locators: Locator[]): Record<Locator, string> {
  const out: Record<Locator, string> = {};
  locators.forEach((l) => {
    out[l] = l;
  });
  return out;
}
