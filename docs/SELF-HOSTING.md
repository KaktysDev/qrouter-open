# Self-hosting QRouter

To try QRouter without any account, use the
[local demo](../README.md#quickstart-no-accounts-no-keys). This page is for a
deployment that other people sign in to.

Copy `.env.local.example` to `.env.local` and fill in what you use. The example
file documents each variable. Never commit a filled-in copy.

## What each feature needs

| Feature | Needs |
| --- | --- |
| Accounts, storage, job queue | A Supabase project: URL, anon key, service-role key |
| Server secrets | `KEY_ENCRYPTION_SECRET`, `CRON_SECRET` |
| Users' own IonQ and IBM keys | The two secrets above. Runs on real quantum processors also need the compiler in the [simulator worker](../services/simulator/README.md) |
| Prepaid credits | Stripe keys, and a webhook to `/api/billing/webhook` |
| Your own provider accounts | Provider credentials, `QROUTER_NATIVE_RATES_JSON`, and for QPUs a compiler worker |
| A larger simulator | The [simulator worker](../services/simulator/README.md): `VULTR_SIMULATOR_URL`, `VULTR_SIMULATOR_TOKEN` |
| Repository import | A GitHub App |
| Console assistant | `GEMINI_API_KEY` or `VULTR_INFERENCE_API_KEY` |
| Contact form email | `CONTACT_EMAIL_TO`, `RESEND_API_KEY`, and a verified sender |

## Database

For a new project, run these in the Supabase SQL editor, in this order. All are
under `supabase/`:

1. `schema.sql`
2. `qrouter.sql`
3. `access.sql`
4. `support.sql`
5. `chat.sql`
6. `contact.sql`
7. `qci-v2.sql`
8. every file in [`migrations/`](../supabase/migrations/README.md), in name order

For an existing project, run only the migrations it has not had.

The last migrations matter for safety: they stop signed-in users from writing to
tables directly and add the storage for provider keys. Do not skip them.

## Sign-in and access

Enable the Google or GitHub provider in Supabase Auth. Turn **off** the Email,
phone and anonymous sign-ins, which the app does not use and which would let
someone register an invited address before its owner does. Keep "Confirm email"
and "Secure email change" on. The console is closed to anyone who is not on the
list, so add your own address:

```sql
insert into public.allowed_emails (email, added_by)
values ('you@example.com', 'setup') on conflict (email) do nothing;
```

People who ask for access from the sign-in page are stored in
`public.waitlist_submissions`. To let someone in, add their address the same way.

## Provider keys

`KEY_ENCRYPTION_SECRET` encrypts users' provider keys (AES-256-GCM, bound to the
workspace and provider). Use at least 32 random characters:

```bash
openssl rand -base64 32
```

Keep it safe and do not change it casually: saved keys cannot be read with a
different secret, and users would have to add them again.

## Your own hardware accounts

They stay locked unless both of these are true:

- `QROUTER_PLATFORM_HARDWARE` is `on`, and
- the workspace has a row with `enabled = true` in
  `public.platform_hardware_access`.

Leave them off until you have set dated rates and tested each provider with a
small job. An adapter and a catalog entry are not enough.

## Limits

| Variable | What it limits | Default |
| --- | --- | --- |
| `QROUTER_RATE_LIMIT_PER_MINUTE` | Requests per workspace per minute | 600 |
| `QROUTER_MAX_ACTIVE_JOBS` | Queued or running jobs per workspace | 50 |
| `QROUTER_MAX_ACTIVE_API_KEYS` | API keys per workspace | 25 |

If you open sign-up to strangers, lower these and check what your simulator host
costs when it is busy.

## Schedulers

A job starts as soon as it is submitted. `vercel.json` also runs the queue every
minute, which handles retries, provider polling, jobs unlocked by a payment and
webhooks, plus the daily index refresh and provider health check. Vercel sends
`CRON_SECRET` with each call, so set it or none of these runs.

Vercel's Hobby plan only allows daily crons and refuses the deployment: change the
queue's schedule to `0 4 * * *`. Outside Vercel, call `POST /api/internal/jobs`
every minute with `Authorization: Bearer $CRON_SECRET`.

## The index on its own subdomain

Attach `qci.<your-domain>` to the same deployment and set `NEXT_PUBLIC_QCI_URL`
to that address. Until then the page is at `/qci`.

## Before you open it to others

- Demo mode and the auth bypass are ignored in production. Leave both unset.
- Run the Supabase security advisor and check that no table is writable by
  `anon` or `authenticated`.
- Fill in the company details marked in `/terms` and `/privacy`, and have them
  reviewed. They are placeholders.
