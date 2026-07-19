-- Uploader attribution: capture each member's name/email/avatar (from their
-- OAuth identity) into their profile, and let members read each other's
-- profiles so the app can show who uploaded each image.

alter table public.profiles
  add column if not exists email        text,
  add column if not exists display_name text,
  add column if not exists avatar_url   text;

-- Populate identity fields when an invite code is redeemed.
create or replace function public.redeem_invite_code(p_code text)
  returns void
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_name   text;
  v_avatar text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  if exists (select 1 from public.profiles where id = v_uid) then
    return;
  end if;

  update public.invite_codes
     set used_by = v_uid, used_at = now()
   where code = p_code
     and used_by is null;

  if not found then
    raise exception 'Invalid or already-used invite code';
  end if;

  select u.email,
         coalesce(
           u.raw_user_meta_data ->> 'full_name',
           u.raw_user_meta_data ->> 'name',
           u.email
         ),
         coalesce(
           u.raw_user_meta_data ->> 'avatar_url',
           u.raw_user_meta_data ->> 'picture'
         )
    into v_email, v_name, v_avatar
    from auth.users u
   where u.id = v_uid;

  insert into public.profiles (id, invite_code, email, display_name, avatar_url)
  values (v_uid, p_code, v_email, v_name, v_avatar);
end;
$$;

grant execute on function public.redeem_invite_code(text) to authenticated;

-- Backfill members who activated before this migration.
update public.profiles p
   set email        = u.email,
       display_name = coalesce(
         u.raw_user_meta_data ->> 'full_name',
         u.raw_user_meta_data ->> 'name',
         u.email
       ),
       avatar_url   = coalesce(
         u.raw_user_meta_data ->> 'avatar_url',
         u.raw_user_meta_data ->> 'picture'
       )
  from auth.users u
 where u.id = p.id
   and (p.email is null or p.display_name is null);

-- Members can read every profile (needed for uploader attribution).
drop policy if exists "profiles: read (members)" on public.profiles;
create policy "profiles: read (members)"
  on public.profiles for select
  using (public.is_member());
