-- Harden invite redemption against brute force.
--
-- Public sign-ups are open (OAuth only authenticates; the invite code is what
-- grants access), so before this migration *any* Google account could call
-- redeem_invite_code() in a loop and guess a short, human-chosen code like
-- 'SUNSET-4821'. Two changes close that:
--
--   1. mint_invite_code() issues codes with 64 bits of CSPRNG entropy.
--   2. Failed redemptions are counted per user and throttled.
--
-- Note on the throttle: `raise exception` aborts the transaction, which would
-- also roll back the attempt counter — a throttle that raises can never
-- actually count. So the function now RETURNS a status string
-- ('ok' | 'invalid' | 'rate_limited') for the expected outcomes, and the caller
-- reacts to that. Only genuinely exceptional states (no session) still raise.

-- ---------------------------------------------------------------------------
-- Normalised code matching
-- ---------------------------------------------------------------------------
-- Codes are typed by hand, so match case-insensitively and ignore punctuation
-- (the grouping hyphens in 'A3F2-9B01-7C4D-E856' are purely cosmetic).
alter table public.invite_codes
  add column if not exists code_norm text
  generated always as (upper(regexp_replace(code, '[^A-Za-z0-9]', '', 'g'))) stored;

-- Unique so two codes can't normalise to the same string. If this fails you
-- have existing codes differing only by case/punctuation — rename one.
create unique index if not exists invite_codes_code_norm_uniq
  on public.invite_codes (code_norm);

-- ---------------------------------------------------------------------------
-- Per-user attempt counter
-- ---------------------------------------------------------------------------
create table if not exists public.invite_redeem_attempts (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  fail_count   int not null default 0,
  window_start timestamptz not null default now(),
  last_fail_at timestamptz
);

-- RLS on with NO policies: reachable only through the security-definer
-- function below, so a client can neither read nor reset its own counter.
alter table public.invite_redeem_attempts enable row level security;

-- ---------------------------------------------------------------------------
-- Redeem an invite code -> create the caller's profile (activate account)
-- ---------------------------------------------------------------------------
-- Dropped rather than replaced: the return type changes from void to text.
drop function if exists public.redeem_invite_code(text);

create function public.redeem_invite_code(p_code text)
  returns text
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  -- Failed attempts allowed per rolling window. Generous for fat fingers,
  -- useless against a 64-bit code.
  c_max_fails constant int      := 8;
  c_window    constant interval := interval '1 hour';

  v_uid    uuid := auth.uid();
  v_norm   text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_code   text;
  v_fails  int;
  v_start  timestamptz;
  v_email  text;
  v_name   text;
  v_avatar text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  -- Already a member: treat as success (idempotent).
  if exists (select 1 from public.profiles where id = v_uid) then
    return 'ok';
  end if;

  if v_norm = '' then
    return 'invalid';
  end if;

  -- Take the caller's attempt row and hold the lock for the rest of the
  -- transaction, so a burst of parallel guesses can't race past the counter.
  insert into public.invite_redeem_attempts (user_id)
  values (v_uid)
  on conflict (user_id) do nothing;

  select fail_count, window_start
    into v_fails, v_start
    from public.invite_redeem_attempts
   where user_id = v_uid
     for update;

  -- Roll the window over once it has elapsed.
  if v_start < now() - c_window then
    v_fails := 0;
    update public.invite_redeem_attempts
       set fail_count = 0, window_start = now()
     where user_id = v_uid;
  end if;

  if v_fails >= c_max_fails then
    return 'rate_limited';
  end if;

  -- Claim an unused code atomically.
  update public.invite_codes
     set used_by = v_uid, used_at = now()
   where code_norm = v_norm
     and used_by is null
  returning code into v_code;

  if v_code is null then
    update public.invite_redeem_attempts
       set fail_count = fail_count + 1, last_fail_at = now()
     where user_id = v_uid;
    return 'invalid';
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
  values (v_uid, v_code, v_email, v_name, v_avatar);

  -- Activated: they'll never redeem again, so drop the counter row.
  delete from public.invite_redeem_attempts where user_id = v_uid;

  return 'ok';
end;
$$;

-- Postgres grants EXECUTE to PUBLIC by default; revoke so anon can't probe it.
revoke execute on function public.redeem_invite_code(text) from public;
grant execute on function public.redeem_invite_code(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Mint a high-entropy invite code (run from the SQL editor)
-- ---------------------------------------------------------------------------
create or replace function public.mint_invite_code(p_note text default null)
  returns text
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_hex  text;
  v_code text;
begin
  for i in 1..5 loop
    -- 16 hex chars off a v4 UUID = 64 bits from Postgres's CSPRNG, grouped
    -- for legibility. The hyphens are cosmetic; redemption ignores them.
    v_hex := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
    v_code := substr(v_hex, 1, 4) || '-' || substr(v_hex, 5, 4) || '-'
           || substr(v_hex, 9, 4) || '-' || substr(v_hex, 13, 4);

    insert into public.invite_codes (code, note)
    values (v_code, p_note)
    on conflict do nothing;

    if found then
      return v_code;
    end if;
  end loop;

  raise exception 'Could not mint a unique invite code';
end;
$$;

-- Never callable by app users — only from the SQL editor / service role.
revoke execute on function public.mint_invite_code(text) from public;
