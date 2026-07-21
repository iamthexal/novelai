-- Grid thumbnails. Supabase's free tier has no server-side image transforms,
-- so the client generates a small WebP thumbnail at upload time and stores it
-- alongside the original (keyed as <user_id>/<image_id>.thumb.webp, covered by
-- the existing storage policies). The grid loads this; the lightbox still loads
-- the full-resolution original.
--
-- Nullable: rows uploaded before this change (and any upload where thumbnail
-- generation fails) simply fall back to the original image in the grid.

alter table public.images
  add column if not exists thumb_path text;
