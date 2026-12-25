# FLIGHTDECK EFB — Auth setup (Google + Discord)

The new `auth.html` provides sign-in, registration, password reset, Google OAuth, Discord OAuth, and a signed-in account view. Authentication is implemented with Supabase Auth; provider buttons are not active until you configure a Supabase project.

## 1. Create Supabase project
1. Create a project at https://supabase.com/
2. Open Project Settings → API (or API Keys) and copy the project URL and public anon/publishable key.
3. Replace the placeholders in `auth-config.js`. The browser anon key is public by design; never put a service-role key in the app.
4. In Authentication → URL Configuration, set the Site URL to your deployed FLIGHTDECK URL and add redirect URLs for your GitHub Pages site and local development. For example: `https://sryidc.github.io/gigo-efb/**` and `http://localhost:*`.

## 2. Google OAuth
1. In Google Cloud Console create an OAuth client of type Web application.
2. Add the Supabase Auth callback URL shown in Supabase's Google provider setup as an Authorized redirect URI.
3. Add your deployed FLIGHTDECK origin as an Authorized JavaScript origin if the Google setup requests it.
4. Copy the Google Client ID and Client Secret into Supabase → Authentication → Providers → Google, then enable it.

## 3. Discord OAuth
1. Create an application in https://discord.com/developers/applications and open OAuth2.
2. Add the Supabase Auth callback URL shown in the Supabase Discord provider setup to Discord's Redirects.
3. Copy Discord Client ID and Client Secret into Supabase → Authentication → Providers → Discord, then enable it.

Provider secrets belong only in Supabase provider configuration, never in this repository or client code.

## 4. Email auth
Enable Email provider in Supabase Auth. Configure SMTP/email confirmation for production, test signup, email verification, login, and password reset. Decide whether confirmation is mandatory before allowing account access.

## Important
- This is the account UI + authentication provider connection foundation; it does not yet sync FLIGHTDECK settings, checklists, flight history, or paid subscription entitlements.
- Before storing user data, create database tables and enable Row Level Security policies so each user can read/write only their own rows.
- Premium access must be checked server-side using trusted subscription/webhook state. Never unlock paid features using a client-editable localStorage flag.
- Static GitHub Pages can host the front end, but trusted billing webhooks and secret-bearing operations require a backend/edge function.
