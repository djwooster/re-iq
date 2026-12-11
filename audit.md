# Audit

Why the code is written the way it is, area by area.

## Sign-in and access

- **One check for who you are, once per request.** `getViewer` and `getWorkspace` are wrapped in React
  `cache()` (the Next.js auth guide's pattern), so a page, its layout and its actions share one answer
  instead of each asking the database again.
- **`getClaims()`, not `getUser()`.** The session token is verified locally against Supabase's signing
  keys. Everything uses this one check, so the proxy and the pages can never disagree about whether
  you're signed in.
- **Your name and email come from the team list**, read from the database, not the session token: a
  token keeps an old name for up to an hour after a rename.
- **A failed lookup is an error, not "signed out".** Sending a signed-in person to `/login` would
  bounce them straight back.
- **Sign-out ends this browser's session only** (`scope: "local"`, as Supabase recommends).
  Localhost and production share one Supabase project, so the default would sign you out of both.
