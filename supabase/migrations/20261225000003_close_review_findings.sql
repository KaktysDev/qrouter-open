-- Limits and tightenings from a security review of a live database. Safe to re-run.

-- 1. Someone who reads the contact inbox may mark messages read, not rewrite them.
do $do$
begin
  if to_regclass('public.contact_submissions') is not null then
    revoke update on table public.contact_submissions from public, anon, authenticated;
    grant update (read) on table public.contact_submissions to authenticated;
  end if;
end
$do$;

-- 2. Every finished job is copied into one delivery per webhook endpoint, so
-- both the number of endpoints and the size of each copy are limited. ---------
create or replace function public.limit_webhook_endpoints()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('webhook_endpoints:' || new.organization_id::text, 0));
  if (select count(*) from public.webhook_endpoints where organization_id = new.organization_id) >= 5 then
    raise exception 'A workspace can have at most 5 webhook endpoints' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function public.limit_webhook_endpoints() from public, anon, authenticated;
drop trigger if exists webhook_endpoints_limit on public.webhook_endpoints;
create trigger webhook_endpoints_limit before insert on public.webhook_endpoints
  for each row execute function public.limit_webhook_endpoints();

create or replace function public.slim_webhook_delivery()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if octet_length(new.payload #>> '{data,object,result}') > 65536 then
    new.payload := jsonb_set(new.payload, '{data,object,result}',
      '{"omitted": true, "reason": "Result too large for a webhook. Fetch the job to read it."}'::jsonb);
  end if;
  return new;
end $$;
revoke all on function public.slim_webhook_delivery() from public, anon, authenticated;
drop trigger if exists webhook_deliveries_slim on public.webhook_deliveries;
create trigger webhook_deliveries_slim before insert on public.webhook_deliveries
  for each row execute function public.slim_webhook_delivery();

-- 3. A result is visible only once its job has completed, which is when it has
-- been paid for. `finalize_qrouter_job` writes the result itself. -------------
create or replace function public.hide_unsettled_job_result()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.status <> 'completed' then new.result := null; end if;
  return new;
end $$;
revoke all on function public.hide_unsettled_job_result() from public, anon, authenticated;
drop trigger if exists jobs_hide_unsettled_result on public.jobs;
create trigger jobs_hide_unsettled_result before insert or update on public.jobs
  for each row execute function public.hide_unsettled_job_result();

-- Attempts are read by the server only.
revoke select on table public.job_attempts from public, anon, authenticated;

-- 4. Admin actions cannot be called without signing in (each also checks for an
-- admin), and trigger functions cannot be called at all. ----------------------
do $do$
declare fn text;
begin
  foreach fn in array array['public.grant_console_access(text)','public.revoke_console_access(text)',
    'public.decline_waitlist_submission(text)'] loop
    if to_regprocedure(fn) is not null then
      execute format('revoke execute on function %s from public, anon', fn);
      execute format('grant execute on function %s to authenticated', fn);
    end if;
  end loop;
  foreach fn in array array['public.handle_new_user()','public.enforce_email_allowlist()','public.rls_auto_enable()'] loop
    if to_regprocedure(fn) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', fn);
    end if;
  end loop;
end
$do$;
