-- Make the upload destination pluggable, and add thumbnails.
--
-- Supabase Storage egress is metered, and this archive blew through it: every
-- grid tile downloads the full-resolution PNG, and a fresh signed URL on each
-- page load busts the browser cache so it happens again on every visit. New
-- uploads can now go to a different provider (Vercel Blob) instead.
--
-- The provider is recorded PER ROW, not read from config at display time. That
-- is what makes the switch safe: images already in Supabase keep resolving from
-- Supabase forever, and flipping STORAGE_PROVIDER only changes where the NEXT
-- upload lands. No file migration, no flag day, and it works in both directions
-- when you upgrade the Supabase plan later.

alter table public.images
  add column if not exists storage_provider text not null default 'supabase',
  add column if not exists thumb_path text;

-- Guard against a typo'd provider silently making images unresolvable.
alter table public.images
  drop constraint if exists images_storage_provider_check;
alter table public.images
  add constraint images_storage_provider_check
  check (storage_provider in ('supabase', 'blob'));

comment on column public.images.storage_provider is
  'Which backend holds the file: supabase | blob. Set at upload time, never rewritten.';

-- Provider-specific locator for the downscaled grid thumbnail:
--   supabase -> object path within the images bucket
--   blob     -> the public blob URL
-- Null means "no thumbnail" and the full image is used instead, which is the
-- case for every image uploaded before this migration.
comment on column public.images.thumb_path is
  'Locator for the grid thumbnail, or null to fall back to the full image.';

comment on column public.images.storage_path is
  'Provider-specific locator for the full image: bucket path (supabase) or public URL (blob).';
