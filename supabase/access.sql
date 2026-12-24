-- ════════════════════════════════════════════════════════════════════════════
-- QRouter — who may use the console
-- Run after schema.sql and qrouter.sql. Safe to re-run.
--
-- The app calls can_access_console() to decide who may enter /dashboard. Until
-- the function exists that check fails closed, so run this before deploying.
--
-- Add the people who may sign in from the SQL editor (keep real addresses out
-- of version control):
--   insert into public.allowed_emails (email, added_by)
--   values ('you@example.com', 'setup') on conflict (email) do nothing;
-- ════════════════════════════════════════════════════════════════════════════

-- Security definer, so the list stays unreadable to clients while the yes/no
-- answer is available to the signed-in user. A deployment that also keeps an
-- admin list (public.admin_emails) has those accounts let in too.
create or replace function public.can_access_console()
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  caller text := lower(coalesce(auth.jwt() ->> 'email', ''));
  allowed boolean;
begin
  select exists (select 1 from public.allowed_emails a where lower(a.email) = caller) into allowed;
  if not allowed and to_regclass('public.admin_emails') is not null then
    execute 'select exists (select 1 from public.admin_emails where lower(email) = $1)' into allowed using caller;
  end if;
  return allowed;
end $$;
grant execute on function public.can_access_console() to authenticated, anon;
