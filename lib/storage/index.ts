// Pluggable image storage.
//
// Reads dispatch on each row's OWN `storage_provider`, so an archive can hold a
// mix of backends indefinitely and nothing has to be migrated when the setting
// changes. Writes go to whichever provider UPLOAD_PROVIDER names.

import type { SupabaseClient } from "@supabase/supabase-js";
import * as supabaseProvider from "./supabase";
import * as blobProvider from "./blob";
import { isProviderId, type FileRef, type Locator, type ProviderId, type UploadResult } from "./types";

export type { FileRef, Locator, ProviderId, UploadResult } from "./types";
export { isProviderId } from "./types";

/**
 * Where NEW uploads go. Flip this to "supabase" once the Supabase plan is
 * upgraded; images already in Blob keep loading from Blob, because resolution
 * is per-row rather than per-config.
 *
 * Public so the browser can pick a provider at upload time.
 */
export const UPLOAD_PROVIDER: ProviderId = isProviderId(
  process.env.NEXT_PUBLIC_STORAGE_PROVIDER,
)
  ? process.env.NEXT_PUBLIC_STORAGE_PROVIDER
  : "supabase";

/** Store one image (and its optional thumbnail) in the configured provider. */
export async function uploadImage(
  supabase: SupabaseClient,
  opts: {
    userId: string;
    id: string;
    file: File;
    thumb: Blob | null;
    ext: string;
  },
): Promise<UploadResult & { provider: ProviderId }> {
  const result =
    UPLOAD_PROVIDER === "blob"
      ? await blobProvider.upload(opts)
      : await supabaseProvider.upload(supabase, opts);
  return { ...result, provider: UPLOAD_PROVIDER };
}

/**
 * Delete the files behind a set of images, grouped by the provider that holds
 * them. Safe to call with a mixed set — that's the normal case once the upload
 * provider has been switched at least once.
 */
export async function removeFiles(
  supabase: SupabaseClient,
  targets: {
    provider: ProviderId;
    locator: Locator;
    thumbLocator: Locator | null;
  }[],
) {
  const supabasePaths: Locator[] = [];
  const blobUrls: Locator[] = [];

  targets.forEach((t) => {
    const bucket = t.provider === "blob" ? blobUrls : supabasePaths;
    bucket.push(t.locator);
    if (t.thumbLocator) bucket.push(t.thumbLocator);
  });

  await Promise.all([
    supabaseProvider.remove(supabase, supabasePaths),
    blobProvider.remove(blobUrls),
  ]);
}

/**
 * Clean up files whose `images` row failed to insert. Identical to removeFiles
 * for a single image — named separately because the intent (undo a half-done
 * upload) is worth reading at the call site.
 */
export async function rollbackUpload(
  supabase: SupabaseClient,
  provider: ProviderId,
  locator: Locator,
  thumbLocator: Locator | null,
) {
  await removeFiles(supabase, [{ provider, locator, thumbLocator }]);
}

/**
 * Resolve a mixed set of file references to displayable URLs, keyed by
 * "<provider>:<locator>" so two providers can't collide on the same string.
 */
export async function resolveUrls(
  supabase: SupabaseClient,
  refs: FileRef[],
): Promise<Record<string, string>> {
  const supabaseLocators: Locator[] = [];
  const blobLocators: Locator[] = [];
  refs.forEach((r) => {
    if (r.provider === "blob") blobLocators.push(r.locator);
    else supabaseLocators.push(r.locator);
  });

  const [signed, blobUrls] = await Promise.all([
    supabaseProvider.resolveUrls(supabase, supabaseLocators),
    Promise.resolve(blobProvider.resolveUrls(blobLocators)),
  ]);

  const out: Record<string, string> = {};
  for (const [locator, url] of Object.entries(signed)) {
    out[refKey({ provider: "supabase", locator })] = url;
  }
  for (const [locator, url] of Object.entries(blobUrls)) {
    out[refKey({ provider: "blob", locator })] = url;
  }
  return out;
}

/** Key for the map returned by resolveUrls. */
export function refKey(ref: FileRef): string {
  return ref.provider + ":" + ref.locator;
}
