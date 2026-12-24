# Migrations

Changes for a database that already runs an earlier version, applied in file
name order with the Supabase CLI or the SQL editor. They are not a full setup:
a new project runs the files in `supabase/` first, in the order given in
[docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.md).

New migrations are created with `supabase migration new <name>`.

## `20261223000000_restrict_client_writes.sql`

Limits browser roles to reading the tables the server writes, keeps server-only
functions callable by the service role only, and adds size limits to support
requests. It also adds `cancel_qrouter_job`, which the cancel endpoints use to
release a reservation.

It is safe to re-run, skips anything that is not installed, and changes no rows.
Deploy the matching application code first: the support form in earlier builds
writes with the signed-in session.

## `20261224000000_own_provider_keys.sql`

Adds encrypted storage for each workspace's own IonQ and IBM keys, the
per-workspace switch for the deployment's hardware accounts, and the current
machine list.
