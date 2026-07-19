-- Prevent re-uploading the same image (per account).
-- We store a SHA-256 of the file bytes and enforce uniqueness per user, so the
-- same file can't be added twice to your own archive — while two different
-- users can still each have their own copy of an identical image.

alter table public.images
  add column if not exists sha256 text;

-- Per-user uniqueness. Partial (WHERE sha256 is not null) so any pre-existing
-- rows without a hash are unaffected.
create unique index if not exists images_user_sha256_uniq
  on public.images (user_id, sha256)
  where sha256 is not null;
