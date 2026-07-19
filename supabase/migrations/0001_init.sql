-- NovelAI Archive — initial schema
-- Accounts are invite-only: a user authenticates with OAuth (GitHub/Google),
-- then must redeem a single-use invite code to become a member (get a profile).
-- All image data is per-account and protected by row-level security.

-- ---------------------------------------------------------------------------
-- Members / profiles
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  invite_code text,
  created_at  timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- A user may read only their own profile (used to check membership).
create policy "profiles: read own"
  on public.profiles for select
  using (id = auth.uid());

-- Inserts happen only through redeem_invite_code() (security definer), so no
-- direct insert/update/delete policies are granted to users.

-- ---------------------------------------------------------------------------
-- Invite codes (managed by you from the SQL editor / dashboard)
-- ---------------------------------------------------------------------------
create table if not exists public.invite_codes (
  code       text primary key,
  note       text,
  used_by    uuid references auth.users (id) on delete set null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);

-- RLS is enabled with NO user-facing policies: codes are never listed or read
-- by clients. Redemption is done server-side via redeem_invite_code().
alter table public.invite_codes enable row level security;

-- Mint codes like:  insert into public.invite_codes (code, note) values ('ABCD-1234', 'for Sam');

-- ---------------------------------------------------------------------------
-- Membership helper
-- ---------------------------------------------------------------------------
create or replace function public.is_member()
  returns boolean
  language sql
  stable
  security definer
  set search_path = public
as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;

grant execute on function public.is_member() to authenticated;

-- ---------------------------------------------------------------------------
-- Redeem an invite code -> create the caller's profile (activate account)
-- ---------------------------------------------------------------------------
create or replace function public.redeem_invite_code(p_code text)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  -- Already a member: treat as success (idempotent).
  if exists (select 1 from public.profiles where id = v_uid) then
    return;
  end if;

  -- Claim an unused code atomically.
  update public.invite_codes
     set used_by = v_uid, used_at = now()
   where code = p_code
     and used_by is null;

  if not found then
    raise exception 'Invalid or already-used invite code';
  end if;

  insert into public.profiles (id, invite_code) values (v_uid, p_code);
end;
$$;

grant execute on function public.redeem_invite_code(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Images (metadata; the file itself lives in Storage)
-- ---------------------------------------------------------------------------
create table if not exists public.images (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  storage_path text not null,
  name         text not null default '',
  prompt       text not null default '',
  fav          boolean not null default false,
  taken_at     timestamptz not null default now(), -- original file time (for date grouping)
  created_at   timestamptz not null default now()
);

create index if not exists images_user_taken_idx
  on public.images (user_id, taken_at desc);

alter table public.images enable row level security;

create policy "images: read own"
  on public.images for select
  using (user_id = auth.uid());

create policy "images: insert own (members only)"
  on public.images for insert
  with check (user_id = auth.uid() and public.is_member());

create policy "images: update own"
  on public.images for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "images: delete own"
  on public.images for delete
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Storage bucket for the image files (private; served via signed URLs)
-- Objects are keyed as  <user_id>/<image_id>.<ext>
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('images', 'images', false)
on conflict (id) do nothing;

create policy "storage images: read own"
  on storage.objects for select
  using (
    bucket_id = 'images'
    and split_part(name, '/', 1) = auth.uid()::text
  );

create policy "storage images: insert own (members only)"
  on storage.objects for insert
  with check (
    bucket_id = 'images'
    and split_part(name, '/', 1) = auth.uid()::text
    and public.is_member()
  );

create policy "storage images: update own"
  on storage.objects for update
  using (
    bucket_id = 'images'
    and split_part(name, '/', 1) = auth.uid()::text
  );

create policy "storage images: delete own"
  on storage.objects for delete
  using (
    bucket_id = 'images'
    and split_part(name, '/', 1) = auth.uid()::text
  );
