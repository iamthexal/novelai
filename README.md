# NovelAI Archive

A private, invite-only archive for your NovelAI image generations. Friends sign
in with Google, redeem an invite code, then drag-and-drop their PNGs —
prompts (base + character) are read straight from the file metadata. Images and
data are stored per-account in Supabase.

- **Auth:** Google OAuth (Supabase Auth)
- **Access:** invite-only — a single-use code activates each account
- **Storage:** images in a private Supabase Storage bucket (served via signed URLs)
- **Data:** shared gallery — all members see every image; only the owner can
  edit/delete their own (enforced by row-level security)
- **Hosting:** Vercel (prod) + local dev, both configured through env vars

## 1. Create a Supabase project

Create a project at [supabase.com](https://supabase.com). From **Project
Settings → API** grab:

- **Project URL** → `NEXT_PUBLIC_SUPABASE_URL`
- **anon public key** → `NEXT_PUBLIC_SUPABASE_ANON_KEY`

## 2. Run the database migration

In the Supabase dashboard open **SQL Editor** and run each migration in
[`supabase/migrations/`](supabase/migrations) in order:

1. [`0001_init.sql`](supabase/migrations/0001_init.sql) — the `profiles`,
   `invite_codes`, and `images` tables, row-level security policies, the
   `redeem_invite_code()` function, and the private `images` storage bucket.
2. [`0002_dedup.sql`](supabase/migrations/0002_dedup.sql) — a per-user SHA-256
   uniqueness constraint so the same image can't be uploaded to your archive
   twice.
3. [`0003_shared_gallery.sql`](supabase/migrations/0003_shared_gallery.sql) —
   makes it a **shared** gallery: every activated member sees all images, while
   insert/update/delete stay owner-only (a friend can view but can't delete your
   images).
4. [`0004_uploader_profiles.sql`](supabase/migrations/0004_uploader_profiles.sql)
   — captures each member's name/avatar from their OAuth identity so the
   gallery can show who uploaded what.
5. [`0005_invite_hardening.sql`](supabase/migrations/0005_invite_hardening.sql)
   — makes invite codes unguessable: `mint_invite_code()` for high-entropy
   codes, plus a per-user throttle on failed redemptions.

## 3. Enable OAuth providers

In **Authentication → Providers**, enable **Google** and paste in the client
ID/secret (created in the Google Cloud console). Full walkthrough:
[docs/google-oauth-setup.md](docs/google-oauth-setup.md). Set the provider's
callback URL to:

```
https://YOUR-PROJECT-ref.supabase.co/auth/v1/callback
```

In **Authentication → URL Configuration**, add your app origins to the redirect
allow-list:

```
http://localhost:3000/**
https://your-app.vercel.app/**
```

> Public sign-ups can stay enabled — OAuth just authenticates a user. Access is
> gated by the invite code, which is what actually creates their account
> (`profiles` row). No profile = no data access (enforced by RLS).

## 4. Mint invite codes

Run this in the SQL Editor for each friend, then share the code it returns:

```sql
select public.mint_invite_code('for Sam');
-- A3F2-9B01-7C4D-E856
```

Codes are single-use; redeeming one creates the caller's profile and marks the
code used. Entry is case-insensitive and ignores the hyphens.

> Don't hand-write codes. Anyone with a Google account can sign in and call
> `redeem_invite_code()`, so a memorable code like `SUNSET-4821` is guessable.
> `mint_invite_code()` issues 64 bits of entropy, and failed attempts are
> throttled at 8 per hour per account.

## 5. Configure environment variables

Copy `.env.example` to `.env.local` and fill in the two values:

```bash
cp .env.example .env.local
```

```
NEXT_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT-ref.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-public-key
```

On **Vercel**, add the same two variables under **Project Settings →
Environment Variables** (Production + Preview + Development).

## 6. Run it

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). You'll be sent to `/login`,
sign in with Google, enter an invite code, and land in the archive.

## Deploy on Vercel

Push the repo and import it on [Vercel](https://vercel.com/new). Make sure the
two `NEXT_PUBLIC_SUPABASE_*` env vars are set, and that your Vercel domain is in
the Supabase redirect allow-list (step 3).
