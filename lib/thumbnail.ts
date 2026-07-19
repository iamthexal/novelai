// Grid thumbnails.
//
// A tile in the 5-column grid paints at roughly 200-260 CSS px wide, but the
// archive was serving the original NovelAI PNG for it — commonly 1-2 MB at
// 832x1216. That is the bulk of the egress bill: ~95% of every byte downloaded
// for the grid was thrown away by the browser's downscale.
//
// Thumbnails are generated in the browser at upload time (no server compute,
// no extra egress to read the original back) and stored alongside the full
// image. The lightbox still loads the original.

/** Longest edge of the generated thumbnail, in pixels. */
const MAX_EDGE = 512;
/** WebP quality. 0.72 is visually clean at tile size and very small. */
const QUALITY = 0.72;

/**
 * Downscale an image file to a small WebP blob.
 *
 * Returns null if the browser can't decode or encode it — callers treat that
 * as "no thumbnail" and fall back to the full image, which costs bandwidth but
 * never breaks the tile.
 */
export async function makeThumbnail(file: File): Promise<Blob | null> {
  try {
    if (typeof createImageBitmap !== "function") return null;

    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!width || !height) {
      bitmap.close();
      return null;
    }

    // Only ever shrink: upscaling a small source would make the "thumbnail"
    // bigger than the original.
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return null;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", QUALITY),
    );

    // Some browsers silently hand back a PNG when WebP encoding is
    // unsupported, which can be larger than the source. Only keep the
    // thumbnail if it's actually smaller.
    if (!blob || blob.size >= file.size) return null;
    return blob;
  } catch {
    return null;
  }
}
