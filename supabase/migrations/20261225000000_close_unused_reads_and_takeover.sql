-- Two tightenings. Safe to re-run.

-- 1. Nothing reads these with a visitor's or a signed-in person's own access,
-- so neither may. `backends` gains the names of machines found on people's own
-- provider accounts, and `provider_metrics` holds collector data. The server
-- reads and writes both as before. --------------------------------------------
drop policy if exists "backends: public read" on public.backends;
drop policy if exists "provider_metrics: authenticated read" on public.provider_metrics;
revoke select on table public.backends, public.provider_metrics from public, anon, authenticated;

-- 2. Lists such as admin_emails grant access by address, and sign-up checks
-- only new accounts. This stops an existing account from being renamed onto a
-- listed address. -------------------------------------------------------------
create or replace function public.guard_listed_email_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  target text := lower(coalesce(new.email, ''));
  listed boolean := false;
  list_name text;
begin
  if target = lower(coalesce(old.email, '')) then return new; end if;
  foreach list_name in array array['allowed_emails', 'contact_viewers', 'admin_emails'] loop
    if to_regclass('public.' || list_name) is not null then
      execute format('select exists (select 1 from public.%I where lower(email) = $1)', list_name) into listed using target;
      if listed then
        raise exception 'This address is reserved and cannot be moved onto an existing account' using errcode = '42501';
      end if;
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.guard_listed_email_change() from public, anon, authenticated;
drop trigger if exists guard_listed_email_change on auth.users;
create trigger guard_listed_email_change before update of email on auth.users
  for each row execute function public.guard_listed_email_change();
