-- Aligns database privileges with how the application reads and writes data.
-- The server writes these tables with the service role. Browser roles keep the
-- read access that the existing row level security policies give them.
-- Safe to re-run and to paste into the SQL editor: anything that is not
-- installed in this database is skipped. No rows are changed or removed.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- 1. Table privileges -------------------------------------------------------
do $do$
declare target text;
begin
  foreach target in array array[
    'allowed_emails','api_keys','api_rate_windows','artifacts','assistant_usage',
    'backends','chat_messages','chat_threads','circuits','contact_viewers','credit_accounts',
    'execution_groups','github_connections','job_attempts',
    'job_events','jobs','ledger_entries','organization_members','organizations','profiles',
    'projects','provider_health','provider_keys','provider_metrics','provider_usage_reconciliation',
    'qci_factors','qci_index_points','qci_observations','qci_refresh_runs','qci_snapshots','quotes',
    'rate_limit_windows','waitlist_submissions','webhook_deliveries','webhook_endpoints'
  ] loop
    if to_regclass('public.' || target) is not null then
      execute format('revoke insert, update, delete, truncate on table public.%I from public, anon, authenticated', target);
    end if;
  end loop;

  -- Inbox tools may still update these two with the signed-in session.
  foreach target in array array['contact_submissions','user_reports'] loop
    if to_regclass('public.' || target) is not null then
      execute format('revoke insert, delete, truncate on table public.%I from public, anon, authenticated', target);
      execute format('revoke update on table public.%I from public, anon', target);
    end if;
  end loop;

  -- The stored key hash is not readable by browser roles.
  if to_regclass('public.api_keys') is not null then
    revoke select on public.api_keys from public, anon, authenticated;
    grant select (id, organization_id, created_by, name, key_prefix, environment, scopes,
                  last_used_at, expires_at, revoked_at, created_at)
      on public.api_keys to authenticated;
  end if;
end
$do$;

-- 2. Policies that no longer have a matching privilege ----------------------
do $do$
begin
  if to_regclass('public.profiles') is not null then
    drop policy if exists "profiles: update own" on public.profiles;
  end if;
  if to_regclass('public.organizations') is not null then
    drop policy if exists "organizations: admin update" on public.organizations;
    drop policy if exists "org admin update" on public.organizations;
  end if;
  if to_regclass('public.api_keys') is not null then
    drop policy if exists "api_keys: admin write" on public.api_keys;
    drop policy if exists "api key admin write" on public.api_keys;
  end if;
  if to_regclass('public.github_connections') is not null then
    drop policy if exists "github connection admin write" on public.github_connections;
  end if;
  if to_regclass('public.projects') is not null then
    drop policy if exists "project member write" on public.projects;
  end if;
  if to_regclass('public.user_reports') is not null then
    drop policy if exists "reports: insert own" on public.user_reports;
  end if;
  -- The old webhook policies also covered reads, so a read-only one replaces them.
  if to_regclass('public.webhook_endpoints') is not null
     and to_regprocedure('public.is_org_admin(uuid)') is not null then
    drop policy if exists "webhooks: admin all" on public.webhook_endpoints;
    drop policy if exists "webhook admin" on public.webhook_endpoints;
    drop policy if exists "webhooks: admin read" on public.webhook_endpoints;
    create policy "webhooks: admin read" on public.webhook_endpoints
      for select using (public.is_org_admin(organization_id));
  end if;
end
$do$;

-- 3. Server-only functions --------------------------------------------------
do $do$
declare signature text;
begin
  foreach signature in array array[
    'public.add_credits(uuid,numeric,text,jsonb)',
    'public.claim_qrouter_jobs(integer,integer)',
    'public.claim_qrouter_poll_jobs(integer,integer)',
    'public.claim_webhook_deliveries(integer,integer)',
    'public.consume_api_rate_limit(uuid,integer)',
    'public.consume_assistant_quota(uuid,integer,bigint,integer)',
    'public.consume_rate_limit(text,integer,integer)',
    'public.erase_user_personal_data(uuid)',
    'public.finalize_qrouter_job(uuid,text,jsonb,text,numeric)',
    'public.purge_circuit_data(uuid,uuid)',
    'public.purge_expired_circuits(integer)',
    'public.purge_rate_limit_windows(interval)',
    'public.queue_execution_group_with_quotes(uuid,jsonb)',
    'public.queue_job_with_quote(uuid,numeric,numeric,numeric,numeric,jsonb,timestamptz)',
    'public.record_assistant_tokens(uuid,bigint,integer)',
    'public.release_job_credits(uuid,numeric)',
    'public.requeue_awaiting_payment_execution_groups(uuid,integer)',
    'public.requeue_awaiting_payment_jobs(uuid,integer)',
    'public.reserve_job_credits(uuid,numeric)',
    'public.settle_job_credits(uuid,numeric,numeric)'
  ] loop
    if to_regprocedure(signature) is not null then
      execute format('revoke all on function %s from public, anon, authenticated', signature);
      execute format('grant execute on function %s to service_role', signature);
    end if;
  end loop;
end
$do$;

-- 4. Support report size limits ---------------------------------------------
do $do$
begin
  if to_regclass('public.user_reports') is not null then
    alter table public.user_reports drop constraint if exists user_reports_length_check;
    alter table public.user_reports add constraint user_reports_length_check check (
      char_length(subject) <= 200
      and char_length(message) <= 5000
      and char_length(coalesce(admin_notes, '')) <= 5000
      and char_length(coalesce(email, '')) <= 320
    ) not valid;
  end if;
end
$do$;

-- 5. Account erasure looks the address up in the sign-in record --------------
do $do$
begin
  if to_regprocedure('public.erase_user_personal_data(uuid)') is not null then
    execute $fn$
create or replace function public.erase_user_personal_data(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare target_email text;solo_org uuid;erased jsonb;anonymized text;
begin
  -- The sign-in record is the source of truth for the address.
  select email into target_email from auth.users where id=p_user_id;
  -- md5 is a builtin; pgcrypto's digest() lives in the extensions schema and
  -- would not resolve under this function's pinned search_path.
  anonymized='erased-'||md5(p_user_id::text)||'@erased.invalid';

  -- Purge circuit payloads for every organization this user is the only member
  -- of. Shared workspaces keep their data — it belongs to the other members.
  for solo_org in
    select member.organization_id from public.organization_members member
     where member.user_id=p_user_id
       and (select count(*) from public.organization_members other
             where other.organization_id=member.organization_id)=1
  loop
    perform public.purge_circuit_data(circuit.id,circuit.organization_id)
       from public.circuits circuit
      where circuit.organization_id=solo_org
        and not exists(
          select 1 from public.execution_groups grp
           where grp.circuit_id=circuit.id and grp.status in('queued','running','awaiting_payment')
        );
    update public.jobs set source='',result=null,analysis=jsonb_build_object('erased',true)
     where organization_id=solo_org;
    delete from public.job_attempts where job_id in(select id from public.jobs where organization_id=solo_org);
    update public.job_events set payload='{}'::jsonb
     where job_id in(select id from public.jobs where organization_id=solo_org);
    update public.webhook_deliveries set payload='{}'::jsonb
     where job_id in(select id from public.jobs where organization_id=solo_org);
    delete from public.webhook_endpoints where organization_id=solo_org;
    delete from public.github_connections where organization_id=solo_org;
    update public.api_keys set revoked_at=coalesce(revoked_at,now()) where organization_id=solo_org;
  end loop;

  -- Detach the person from everything that outlives them.
  update public.jobs set user_id=null where user_id=p_user_id;
  update public.circuits set user_id=null where user_id=p_user_id;
  update public.execution_groups set user_id=null where user_id=p_user_id;
  update public.api_keys set created_by=null where created_by=p_user_id;
  update public.organizations set created_by=null where created_by=p_user_id;

  -- Personal data proper.
  delete from public.organization_members where user_id=p_user_id;
  update public.profiles
     set email=anonymized,full_name=null,company=null,stripe_customer_id=null,preferences='{}'::jsonb
   where id=p_user_id;
  if target_email is not null then
    delete from public.allowed_emails where lower(email)=lower(target_email);
    if to_regclass('public.admin_emails') is not null then
      delete from public.admin_emails where lower(email)=lower(target_email);
    end if;
    delete from public.waitlist_submissions where lower(email)=lower(target_email);
    delete from public.contact_submissions where lower(email)=lower(target_email);
  end if;

  erased=jsonb_build_object(
    'user_id',p_user_id,
    'profile_anonymized',true,
    'retained','credit_accounts, ledger_entries, quotes and organizations are kept for financial records and carry no personal data once detached',
    'next_step','delete the auth.users row to complete erasure'
  );
  return erased;
end$$;
    $fn$;
  end if;
end
$do$;

-- 7. Cancellation releases funds only while no provider holds the job --------
-- The check and the release share one row lock, so a dispatch claim cannot
-- land between them. 'submitting' and 'changed' leave the job and funds alone.
do $do$
begin
  if to_regclass('public.jobs') is not null
     and to_regprocedure('public.finalize_qrouter_job(uuid,text,jsonb,text,numeric)') is not null then
    execute $fn$
create or replace function public.cancel_qrouter_job(p_job_id uuid, p_organization_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare current_job public.jobs%rowtype;
begin
  select * into current_job from public.jobs
   where id = p_job_id and organization_id = p_organization_id
   for update;
  if not found or current_job.status in ('completed', 'failed', 'cancelled') then
    return 'changed';
  end if;
  -- A worker holds the job. A synchronous result clears the lease shortly
  -- before settling, so a recent provider id counts too. 120 seconds matches
  -- JOB_LEASE_SECONDS.
  if current_job.status = 'dispatching'
     and (current_job.lease_expires_at > now()
       or (current_job.provider_job_id is not null and current_job.updated_at > now() - interval '120 seconds')) then
    return 'submitting';
  end if;
  -- The provider has the job: only its confirmation may end it.
  if current_job.status in ('submitted', 'processing', 'cancellation_requested')
     and current_job.provider_job_id is not null then
    return 'changed';
  end if;
  perform public.finalize_qrouter_job(p_job_id, 'cancelled', null, null, null);
  return 'cancelled';
end $$;
    $fn$;
    revoke all on function public.cancel_qrouter_job(uuid, uuid) from public, anon, authenticated;
    grant execute on function public.cancel_qrouter_job(uuid, uuid) to service_role;
  end if;
end
$do$;

-- 8. Index run logs and the raw archive are server-only ----------------------
-- Both hold operational detail (feed errors, raw provider telemetry) and were
-- readable by any signed-up account. Published index points stay public.
do $do$
declare target text;
begin
  foreach target in array array['qci_observations','qci_refresh_runs'] loop
    if to_regclass('public.' || target) is not null then
      execute format('drop policy if exists %I on public.%I', target || ': authenticated read', target);
      execute format('revoke all on table public.%I from public, anon, authenticated', target);
    end if;
  end loop;
end
$do$;

commit;
