// Shared vocabulary for the storage layer.

/** Backends an image file can live in. Mirrors the DB check constraint. */
export type ProviderId = "supabase" | "blob";

export const PROVIDERS: ProviderId[] = ["supabase", "blob"];

/**
 * Where a file lives, as stored in `images.storage_path` / `images.thumb_path`.
 * The string is provider-specific and opaque to callers:
 *   supabase -> object path inside the `images` bucket ("<userId>/<id>.png")
 *   blob     -> the public blob URL, already fetchable as-is
 */
export type Locator = string;

/** A file to resolve into a displayable URL. */
export type FileRef = { provider: ProviderId; locator: Locator };

/** Result of storing one image (plus its optional thumbnail). */
export type UploadResult = {
  locator: Locator;
  thumbLocator: Locator | null;
};

export function isProviderId(v: unknown): v is ProviderId {
  return typeof v === "string" && (PROVIDERS as string[]).includes(v);
}
