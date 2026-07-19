# Setting up Google sign-in

This walks through creating a Google OAuth client and connecting it to Supabase
so friends can sign in with Google. You do this **once**.

Your Supabase project ref is `yrdztghlujykiejfdyvx`, so a few values below are
already filled in for you.

---

## Part A — Google Cloud Console

### 1. Create / pick a project
1. Go to <https://console.cloud.google.com/>.
2. Top bar → project dropdown → **New Project** (name it e.g. `NovelAI Archive`),
   or select an existing one.

### 2. Configure the OAuth consent screen
1. Left menu → **APIs & Services → OAuth consent screen**.
2. User type: **External** → **Create**.
3. Fill in the required fields:
   - **App name:** `NovelAI Archive` (whatever you like — friends see this)
   - **User support email:** your email
   - **Developer contact email:** your email
   - Logo/links are optional.
4. **Scopes:** click **Add or Remove Scopes** and tick these three, then update:
   - `.../auth/userinfo.email`
   - `.../auth/userinfo.profile`
   - `openid`
5. **Test users:** while the app is in *Testing* mode, only listed emails can
   sign in. Add each friend's Google email here (**+ Add Users**). This is the
   easiest option for a small group — no verification needed.
   - Alternatively, click **Publish App** to allow anyone (Google may ask for
     verification for sensitive scopes; the three above are non-sensitive, so
     publishing is usually instant). Your invite-code gate still keeps it private.
6. Save.

### 3. Create the OAuth client ID
1. Left menu → **APIs & Services → Credentials**.
2. **+ Create Credentials → OAuth client ID**.
3. **Application type:** **Web application**.
4. **Name:** `NovelAI Archive Web` (internal only).
5. **Authorized JavaScript origins** → **+ Add URI**:
   ```
   https://yrdztghlujykiejfdyvx.supabase.co
   ```
6. **Authorized redirect URIs** → **+ Add URI** (this is the important one):
   ```
   https://yrdztghlujykiejfdyvx.supabase.co/auth/v1/callback
   ```
7. **Create.** A dialog shows your **Client ID** and **Client secret** —
   keep this open (or copy both somewhere safe) for Part B.

> The redirect URI must match **exactly**, including `https://` and no trailing
> slash. If it's wrong you'll get `redirect_uri_mismatch` when signing in.

---

## Part B — Supabase dashboard

### 4. Enable the Google provider
1. Open your project at <https://supabase.com/dashboard>.
2. **Authentication → Providers → Google**.
3. Toggle **Enable Sign in with Google** on.
4. Paste the **Client ID** and **Client Secret** from step 3.
5. Leave "Callback URL" as shown (it's the same URL you added in step 6) → **Save**.

### 5. Set the site & redirect URLs
1. **Authentication → URL Configuration**.
2. **Site URL:** your main app URL — for local dev use:
   ```
   http://localhost:3000
   ```
   (change to your Vercel URL for production, or set it to the Vercel URL and
   rely on the redirect list below for localhost).
3. **Redirect URLs** → add both:
   ```
   http://localhost:3000/**
   https://your-app.vercel.app/**
   ```
   (Replace the Vercel one with your real domain once deployed.)
4. Save.

---

## Part C — Test it

1. Make sure the dev server is running (`npm run dev`) and your `.env.local` has
   `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
2. Mint yourself an invite code (Supabase **SQL Editor**):
   ```sql
   insert into public.invite_codes (code, note) values ('SUNSET-4821', 'me');
   ```
3. Open <http://localhost:3000> → **Continue with Google** → pick your account →
   enter the invite code → you're in.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| **`requested path is invalid`** (esp. on Vercel) | Supabase rejected the app's `redirectTo` because that domain isn't allow-listed. Add your exact deployment URL to **Authentication → URL Configuration → Redirect URLs** with a `/**` suffix (see step 5). This is the #1 cause of Vercel login failures. |
| `redirect_uri_mismatch` | The redirect URI in step 6 doesn't exactly match `https://yrdztghlujykiejfdyvx.supabase.co/auth/v1/callback`. (This is the Google→Supabase URI, not your app URL.) |
| `Access blocked: app not verified` / only you can log in | App is in *Testing* mode — add the person's email under **Test users**, or **Publish App**. |
| Redirects back to `/login?error=auth` | Your app origin isn't in Supabase **Redirect URLs** (step 5), or the provider isn't enabled/saved (step 4). |
| "Invalid or already-used invite code" | Codes are single-use; mint a fresh one in the SQL editor. |
| Signs in but bounces to `/invite` forever | Expected until you redeem a valid code — that's what creates your account. |

## For production (Vercel)
- **Set the Supabase redirect allow-list** (**Authentication → URL Configuration**).
  Add every origin you sign in from, each with `/**`. The app sends
  `redirectTo = <current-origin>/auth/callback`, and Supabase returns
  **"requested path is invalid"** for any origin not on this list:
  ```
  http://localhost:3000/**
  https://your-app.vercel.app/**
  https://your-app-*.vercel.app/**   # optional: Vercel preview deployments
  ```
  Also set **Site URL** to your production domain (`https://your-app.vercel.app`).
- Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in
  Vercel **Project Settings → Environment Variables**.
- No Google Cloud changes are needed for new domains — the redirect URI stays the
  Supabase callback URL.
