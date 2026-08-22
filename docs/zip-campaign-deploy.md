# Deploying the Partscout ZIP campaign

The code side is done: this fork's `zip-dynamic-link` branch answers "comment
your ZIP" comments by calling the Partscout dashboard's
`POST /api/instagram/pick-sheet` and DMing the returned share link. What's left
is the account/hosting work below, which requires human logins. Follow
[setup.md](setup.md) for the detailed Meta walkthrough; this file is the
ZIP-specific overlay and order of operations.

## 1. Accounts and hosting (stock OpenReply first)

1. **Meta developer app** (the slow, manual part — start here):
   Instagram Login product, `instagram_business_basic`,
   `instagram_business_manage_comments`, `instagram_business_manage_messages`,
   comment + messaging webhooks. See setup.md. Connect the same professional
   IG account the reels post from.
2. **Resend** account (dashboard login emails) — or SMTP via `EMAIL_SERVER`.
3. **Vercel**: deploy this repo (branch `zip-dynamic-link` or `main` after
   merge). `vercel-build` only runs `prisma generate && next build` — migrations
   are **not** applied during the Vercel build (Railway public Postgres often
   fails from Vercel's build network). After Postgres exists, run once from your
   machine (use Railway's `DATABASE_PUBLIC_URL`):
   ```bash
   DATABASE_URL='postgresql://…proxy.rlwy.net…/railway?sslmode=require' npm run db:migrate
   ```
4. **Railway**: Postgres + Redis + the worker (`npm run worker`), same env as
   the web app.
5. Prove a vanilla static campaign end to end first: campaign with keyword
   `SHEET`, canned DM, comment from a second account, DM arrives. This isolates
   Meta setup pain from the ZIP code path.

## 2. Env additions for the ZIP campaign

On **both** the Vercel web app and the Railway worker (worker is the one that
actually uses it):

```
DYNAMIC_LINK_API_SECRET=<value of INSTAGRAM_PICK_SHEET_SECRET>
```

The matching `INSTAGRAM_PICK_SHEET_SECRET` is already in the dashboard's local
`.env.local`; add the same value to the partscout-admin-dashboard Vercel
project env. The Supabase `ig_pick_sheet_requests` table already exists.

## 3. Create the ZIP campaign

In the OpenReply dashboard, new campaign:

- **Trigger**: any post or reel (or per-reel if you want per-reel stats).
- **Comment has**: "a US ZIP code (dynamic link)".
  - Dynamic link API URL: `https://<dashboard-domain>/api/instagram/pick-sheet`
  - No-yard fallback message: optional; a sane default ships in the code.
- **DM message** (supports `{username} {zip} {partCount} {totalWorth}
  {yardName} {yardCity}`), e.g.:
  > hey {username}, pulled the sheet for {zip} — {partCount} parts worth about
  > {totalWorth} sitting at {yardName} right now. grab it before someone else
  > does:
- **Primary button label**: "Open my pick sheet" (this labels the dynamic link).
- **Second tracked link**: the Junkyard News subscribe URL, label
  "Junkyard News" — this is the second DM button, and the only button on
  no-yard DMs.
- **Follow gate**: ON (decision locked in). The ZIP survives the gate; the
  reveal after the follow check still gets the personalized link.
- **Public reply**: ON with something like "sent it, check your DMs".

## 4. End-to-end test (before any reel mentions it)

From a second account, comment a real ZIP on a live reel:

1. Follow prompt arrives (gate on) → follow → tap button.
2. DM arrives with two buttons; the pick-sheet button opens
   `partscout.app/pick-sheet/shared/…` and the sheet renders.
3. A `no_yard` ZIP (e.g. rural Montana, `59901` if no yard within 30 miles)
   gets the fallback DM with only the newsletter button.
4. Check the log: `select * from ig_pick_sheet_requests order by created_at desc;`
   in the Partscout Supabase, and OpenReply's per-button click stats.

## 5. Flip the reel CTA on

Only after step 4 passes: in reel-studio's `.env.local` set `ZIP_CTA_ENABLED=1`
and restart (`launchctl kickstart -k gui/$UID/com.partscout.reel-studio-server`).
Captions are built at post time, so already-staged reels pick the CTA up
immediately; newly staged scripts start ending on the spoken CTA + pinned pill.

Watch the first days: this IG account was restricted Aug 11. OpenReply uses
only the official private-replies API and respects the 750/hr cap, but keep an
eye on the DM logs early.
