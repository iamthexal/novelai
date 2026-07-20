// Supabase Storage provider: the original backend, kept so every image
// uploaded before the switch keeps working unchanged.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Locator, UploadResult } from "./types";

const BUCKET = "images";

/** How long signed image URLs stay valid (seconds). */
export const SIGNED_URL_TTL = 60 * 60 * 6;

/**
 * Paths per createSignedUrls call. One request carrying thousands of paths is
 * the case that breaks first as the archive grows.
 */
const SIGN_BATCH = 1000;

/* ---------------------------------------------------------------------------
 * Signed-URL cache
 *
 * Supabase mints a NEW token every time you sign a path, so the URL's query
 * string changes on every page load — a different URL is a browser cache miss,
 * and the whole archive gets re-downloaded on every visit. That is the single
 * biggest source of egress here.
 *
 * Caching the signed URLs in localStorage until they are close to expiring
 * keeps the URL byte-identical between visits, so the browser's HTTP cache
 * actually does its job.
 * ------------------------------------------------------------------------- */

const CACHE_KEY = "nai.signedUrls.v1";
/** Re-sign this long before actual expiry, so a URL can't die mid-session. */
const REFRESH_MARGIN_MS = 30 * 60 * 1000;

type CacheEntry = { url: string; exp: number };
type Cache = Record<Locator, CacheEntry>;

function readCache(): Cache {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Cache;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(cache: Cache) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Quota exceeded or storage disabled — caching is an optimisation, so
    // losing it is survivable. Fall back to signing every load.
  }
}

/**
 * Drop expired entries. Deletions remove their own keys explicitly; keeping
 * other live entries matters now that URLs resolve one gallery page at a time.
 */
function pruneCache(cache: Cache): Cache {
  const now = Date.now();
  const next: Cache = {};
  for (const [locator, entry] of Object.entries(cache)) {
    if (entry.exp > now) next[locator] = entry;
  }
  return next;
}

/* ---------------------------------------------------------------------------
 * Provider operations
 * ------------------------------------------------------------------------- */

export async function upload(
  supabase: SupabaseClient,
  opts: {
    userId: string;
    id: string;
    file: File;
    thumb: Blob | null;
    ext: string;
  },
): Promise<UploadResult> {
  const locator = `${opts.userId}/${opts.id}.${opts.ext}`;
  const up = await supabase.storage.from(BUCKET).upload(locator, opts.file, {
    contentType: opts.file.type || "image/png",
    upsert: false,
  });
  if (up.error) throw up.error;

  let thumbLocator: Locator | null = null;
  if (opts.thumb) {
    const path = `${opts.userId}/${opts.id}.thumb.webp`;
    const t = await supabase.storage.from(BUCKET).upload(path, opts.thumb, {
      contentType: "image/webp",
      upsert: false,
    });
    // A missing thumbnail only costs bandwidth, so don't fail the whole upload
    // over it — the grid falls back to the full image.
    if (!t.error) thumbLocator = path;
  }

  return { locator, thumbLocator };
}

export async function remove(supabase: SupabaseClient, locators: Locator[]) {
  if (!locators.length) return;
  await supabase.storage.from(BUCKET).remove(locators);

  // Forget any cached URLs for the deleted files.
  const cache = readCache();
  let touched = false;
  locators.forEach((l) => {
    if (cache[l]) {
      delete cache[l];
      touched = true;
    }
  });
  if (touched) writeCache(cache);
}

/**
 * Resolve bucket paths to signed URLs, reusing cached ones that are still
 * comfortably valid so the browser cache keeps hitting.
 */
export async function resolveUrls(
  supabase: SupabaseClient,
  locators: Locator[],
): Promise<Record<Locator, string>> {
  const out: Record<Locator, string> = {};
  if (!locators.length) return out;

  const cache = pruneCache(readCache());
  const cutoff = Date.now() + REFRESH_MARGIN_MS;

  const stale: Locator[] = [];
  locators.forEach((l) => {
    const hit = cache[l];
    if (hit && hit.exp > cutoff) out[l] = hit.url;
    else stale.push(l);
  });

  for (let i = 0; i < stale.length; i += SIGN_BATCH) {
    const batch = stale.slice(i, i + SIGN_BATCH);
    const { data } = await supabase.storage
      .from(BUCKET)
      .createSignedUrls(batch, SIGNED_URL_TTL);
    const exp = Date.now() + SIGNED_URL_TTL * 1000;
    data?.forEach((s) => {
      if (s.path && s.signedUrl) {
        out[s.path] = s.signedUrl;
        cache[s.path] = { url: s.signedUrl, exp };
      }
    });
  }

  writeCache(cache);
  return out;
}
