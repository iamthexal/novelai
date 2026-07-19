-- Switch to a SHARED gallery: any activated member can view every image,
-- but insert/update/delete stay owner-only (a friend can't delete your images).

-- Images: readable by any member (was: owner-only).
drop policy if exists "images: read own" on public.images;
create policy "images: read (members)"
  on public.images for select
  using (public.is_member());

-- Storage files: any member can read any object in the images bucket
-- (writes remain owner-only via the existing insert/update/delete policies).
drop policy if exists "storage images: read own" on storage.objects;
create policy "storage images: read (members)"
  on storage.objects for select
  using (bucket_id = 'images' and public.is_member());
