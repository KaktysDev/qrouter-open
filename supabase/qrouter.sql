-- QRouter control-plane migration. Run after supabase/schema.sql.
create extension if not exists pgcrypto;

alter table public.profiles add column if not exists full_name text;
alter table public.profiles add column if not exists company text;
alter table public.profiles add column if not exists stripe_customer_id text;
alter table public.profiles add column if not exists billing_setup_complete boolean not null default false;
alter table public.profiles add column if not exists onboarding_complete boolean not null default false;
alter table public.profiles add column if not exists preferences jsonb not null default '{}';

-- Infrastructure credentials are service-role only.
drop policy if exists "provider_keys: authenticated all" on public.provider_keys;
-- Keep the private-pilot auth allowlist installed by schema.sql.

-- created_by is nullable and ON DELETE SET NULL on purpose. handle_new_user()
-- gives every signup an organization it owns, so a NOT NULL / ON DELETE
-- RESTRICT reference would pin the auth.users row forever and make account
-- erasure structurally impossible — including from the Supabase dashboard.
-- Billing history hangs off organization_id, not created_by, so nulling the
-- creator erases the person without orphaning any financial record.
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(), name text not null, slug text not null unique,
  created_by uuid references auth.users(id) on delete set null, stripe_customer_id text,
  billing_setup_complete boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
-- CREATE TABLE IF NOT EXISTS skips an existing table, so repair the column and
-- the constraint explicitly for databases created by schema.sql (which declared
-- `created_by uuid not null ... on delete restrict`).
alter table public.organizations alter column created_by drop not null;
do $$begin
  if exists(
    select 1 from pg_constraint
    where conrelid='public.organizations'::regclass and conname='organizations_created_by_fkey'
      and confdeltype <> 'n'
  ) then
    alter table public.organizations drop constraint organizations_created_by_fkey;
  end if;
end$$;
do $$begin
  if not exists(
    select 1 from pg_constraint
    where conrelid='public.organizations'::regclass and conname='organizations_created_by_fkey'
  ) then
    alter table public.organizations
      add constraint organizations_created_by_fkey
      foreign key (created_by) references auth.users(id) on delete set null;
  end if;
end$$;
create table if not exists public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check(role in('owner','admin','developer','billing','member')),
  created_at timestamptz not null default now(), primary key(organization_id,user_id)
);
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
-- search_path pins pg_temp last on every SECURITY DEFINER function in this file:
-- without it a caller can create a temp object that shadows an unqualified name
-- and have it resolved with the definer's privileges.
create or replace function public.is_org_member(org_id uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$select exists(select 1 from public.organization_members where organization_id=org_id and user_id=auth.uid())$$;
create or replace function public.is_org_admin(org_id uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$select exists(select 1 from public.organization_members where organization_id=org_id and user_id=auth.uid() and role in('owner','admin'))$$;
drop policy if exists "org member read" on public.organizations; create policy "org member read" on public.organizations for select using(public.is_org_member(id));
drop policy if exists "org admin update" on public.organizations;
drop policy if exists "membership read" on public.organization_members; create policy "membership read" on public.organization_members for select using(public.is_org_member(organization_id));
-- Workspaces, memberships and profiles are written by the server only.
drop policy if exists "organizations: admin update" on public.organizations;
drop policy if exists "profiles: update own" on public.profiles;
revoke insert, update, delete, truncate on public.organizations, public.organization_members, public.profiles from anon, authenticated;

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null, name text not null, key_prefix text not null unique,
  key_hash text not null unique, environment text not null default 'live' check(environment in('test','live')),
  scopes text[] not null default array['jobs:read','jobs:write'], last_used_at timestamptz,
  expires_at timestamptz, revoked_at timestamptz, created_at timestamptz not null default now()
);
create index if not exists api_keys_org_idx on public.api_keys(organization_id,created_at desc);
alter table public.api_keys enable row level security;
drop policy if exists "api key member read" on public.api_keys; create policy "api key member read" on public.api_keys for select using(public.is_org_member(organization_id));
drop policy if exists "api key admin write" on public.api_keys;
drop policy if exists "api_keys: admin write" on public.api_keys;
-- RLS is row-level only, so the member read policy also exposed key_hash — the
-- sha256 of the live secret — to every member over PostgREST. Column privileges
-- are the only way to withhold it: drop the table-wide SELECT and grant back
-- every column except key_hash. The console reads api_keys through the service
-- role (src/app/api/v1/api-keys/route.ts:10) and the admin page selects only
-- non-secret columns, so nothing in the app loses access.
revoke select on public.api_keys from anon, authenticated;
grant select (id, organization_id, created_by, name, key_prefix, environment, scopes,
              last_used_at, expires_at, revoked_at, created_at)
  on public.api_keys to authenticated;
-- Writes stay service-role only.
revoke insert, update, delete, truncate on public.api_keys from anon, authenticated;

create table if not exists public.github_connections (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null unique references public.organizations(id) on delete cascade,
  installation_id bigint not null unique, account_login text not null, account_type text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.github_connections enable row level security;
drop policy if exists "github connection member read" on public.github_connections; create policy "github connection member read" on public.github_connections for select using(public.is_org_member(organization_id));
-- Connections are recorded by the server after GitHub verification.
drop policy if exists "github connection admin write" on public.github_connections;
revoke insert, update, delete, truncate on public.github_connections from anon, authenticated;

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null, repository text not null, repository_url text not null, default_branch text not null,
  production_branch text not null, circuit_path text not null, settings jsonb not null default '{}',
  last_deployed_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(organization_id,repository)
);
create index if not exists projects_org_created_idx on public.projects(organization_id,created_at desc);
alter table public.projects enable row level security;
drop policy if exists "project member read" on public.projects; create policy "project member read" on public.projects for select using(public.is_org_member(organization_id));
drop policy if exists "project member write" on public.projects;
revoke insert, update, delete, truncate on public.projects from anon, authenticated;

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null, api_key_id uuid references public.api_keys(id) on delete set null,
  idempotency_key text, name text, input_format text not null check(input_format in('openqasm2','openqasm3')),
  source text not null, source_hash text not null, shots integer not null default 1024 check(shots between 1 and 1000000),
  target text not null default 'auto', routing_mode text not null default 'balanced' check(routing_mode in('balanced','cost','speed','quality')),
  constraints jsonb not null default '{}', analysis jsonb, route_decision jsonb,
  status text not null default 'created' check(status in('created','analyzing','quoted','awaiting_payment','funds_reserved','queued','submitted','processing','completed','failed','cancellation_requested','cancelled')),
  selected_backend_id text, provider_job_id text, result jsonb, error jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  started_at timestamptz, completed_at timestamptz, unique(organization_id,idempotency_key)
);
alter table public.jobs add column if not exists project_id uuid references public.projects(id) on delete set null;
alter table public.jobs add column if not exists failover_enabled boolean not null default true;
alter table public.jobs add column if not exists max_attempts smallint not null default 3 check(max_attempts between 1 and 5);
alter table public.jobs add column if not exists next_attempt_at timestamptz not null default now();
alter table public.jobs add column if not exists lease_expires_at timestamptz;
alter table public.jobs add column if not exists execution_timeout_seconds integer not null default 7200 check(execution_timeout_seconds between 60 and 604800);
alter table public.jobs add column if not exists execution_deadline_at timestamptz;
alter table public.jobs add column if not exists timeout_failover_pending boolean not null default false;
alter table public.jobs add column if not exists request_id text;
alter table public.jobs drop constraint if exists jobs_status_check;
alter table public.jobs add constraint jobs_status_check check(status in('created','analyzing','quoted','awaiting_payment','funds_reserved','queued','dispatching','submitted','processing','completed','failed','cancellation_requested','cancelled'));
create index if not exists jobs_org_created_idx on public.jobs(organization_id,created_at desc);
create index if not exists jobs_status_idx on public.jobs(status,updated_at);
create index if not exists jobs_dispatch_idx on public.jobs(status,next_attempt_at,lease_expires_at);

-- V2 API resources. A circuit is immutable and can be reused by many parent
-- jobs; the existing jobs table remains the durable execution/attempt record.
create table if not exists public.circuits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  api_key_id uuid references public.api_keys(id) on delete set null,
  name text,
  input_format text not null check(input_format in('openqasm2','openqasm3')),
  source text not null,
  source_hash text not null,
  analysis jsonb not null,
  idempotency_key text not null,
  request_hash text not null,
  -- Retention deadline. purge_expired_circuits() scrubs source, results and
  -- artifacts once this passes; the row itself survives so the id keeps
  -- resolving and billing history stays intact.
  expires_at timestamptz not null default now() + interval '90 days',
  released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(organization_id,idempotency_key)
);
alter table public.circuits alter column expires_at set default now() + interval '90 days';
update public.circuits set expires_at = created_at + interval '90 days' where expires_at is null;
create index if not exists circuits_org_created_idx on public.circuits(organization_id,created_at desc);
create index if not exists circuits_retention_idx on public.circuits(expires_at) where released_at is null;
alter table public.circuits enable row level security;
drop policy if exists "circuit member read" on public.circuits;
create policy "circuit member read" on public.circuits for select using(public.is_org_member(organization_id));

create table if not exists public.execution_groups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  circuit_id uuid not null references public.circuits(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  api_key_id uuid references public.api_keys(id) on delete set null,
  idempotency_key text not null,
  request_hash text not null,
  metadata jsonb not null default '{}',
  status text not null default 'queued' check(status in('queued','running','awaiting_payment','completed','failed','cancelled')),
  error jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(organization_id,idempotency_key)
);
create index if not exists execution_groups_org_created_idx on public.execution_groups(organization_id,created_at desc);
create index if not exists execution_groups_circuit_idx on public.execution_groups(circuit_id,created_at desc);
alter table public.execution_groups enable row level security;
drop policy if exists "execution group member read" on public.execution_groups;
create policy "execution group member read" on public.execution_groups for select using(public.is_org_member(organization_id));

alter table public.jobs add column if not exists group_id uuid references public.execution_groups(id) on delete cascade;
alter table public.jobs add column if not exists circuit_id uuid references public.circuits(id) on delete set null;
alter table public.jobs add column if not exists execution_key text;
alter table public.jobs add column if not exists execution_position integer;
create index if not exists jobs_group_idx on public.jobs(group_id,execution_position);
create unique index if not exists jobs_group_execution_key_unique on public.jobs(group_id,execution_key) where group_id is not null;

create table if not exists public.provider_health (
  backend_id text primary key references public.backends(id) on delete cascade,
  configured boolean not null default false,reachable boolean not null default false,
  consecutive_failures integer not null default 0 check(consecutive_failures>=0),
  detail text not null default '',checked_at timestamptz not null default now()
);
alter table public.provider_health enable row level security;
alter table public.jobs enable row level security;
drop policy if exists "job member read" on public.jobs; create policy "job member read" on public.jobs for select using(public.is_org_member(organization_id));
-- CRITICAL: there must be NO user-facing INSERT policy on jobs. The old one
-- validated organization_id and nothing else, so any member could POST a row to
-- /rest/v1/jobs with status='queued', quote_id=null and an expensive QPU in
-- selected_backend_id and have it dispatched to a real provider, unbilled.
-- Both historical policy names are dropped: schema.sql shipped "jobs: member
-- create" and this file shipped "job member create".
-- Every jobs write in the application uses the service role, which bypasses
-- RLS, so removing this is behaviour-neutral:
--   src/app/api/v1/jobs/route.ts:102 and src/lib/qrouter/v2-service.ts:342.
drop policy if exists "job member create" on public.jobs;
drop policy if exists "jobs: member create" on public.jobs;
-- Supabase's default privileges hand anon/authenticated full DML on public
-- tables and RLS is the only thing holding them back; dropping the grant means
-- a future policy mistake is not immediately exploitable.
revoke insert, update, delete on public.jobs from anon, authenticated;
revoke insert, update, delete on public.circuits, public.execution_groups from anon, authenticated;

create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(), job_id uuid not null unique references public.jobs(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade, currency text not null default 'usd',
  provider_cost numeric(14,6) not null, transpiler_fee numeric(14,6) not null, platform_fee numeric(14,6) not null,
  total numeric(14,6) not null, qci_snapshot_id bigint references public.qci_snapshots(id), rate_snapshot jsonb not null,
  expires_at timestamptz not null, accepted_at timestamptz, created_at timestamptz not null default now()
);
alter table public.jobs add column if not exists quote_id uuid references public.quotes(id) on delete set null;
alter table public.quotes enable row level security;
drop policy if exists "quote member read" on public.quotes; create policy "quote member read" on public.quotes for select using(public.is_org_member(organization_id));

create table if not exists public.job_attempts (
  id uuid primary key default gen_random_uuid(), job_id uuid not null references public.jobs(id) on delete cascade,
  attempt integer not null, backend_id text not null, provider_job_id text, status text not null,
  request jsonb, response jsonb, error jsonb, started_at timestamptz not null default now(), finished_at timestamptz,
  unique(job_id,attempt)
);
create table if not exists public.job_events (
  id bigint generated always as identity primary key, job_id uuid not null references public.jobs(id) on delete cascade,
  type text not null, from_status text, to_status text, payload jsonb not null default '{}', created_at timestamptz not null default now()
);
create index if not exists job_events_job_idx on public.job_events(job_id,id);
alter table public.job_attempts enable row level security; alter table public.job_events enable row level security;
drop policy if exists "attempt member read" on public.job_attempts; create policy "attempt member read" on public.job_attempts for select using(exists(select 1 from public.jobs where id=job_id and public.is_org_member(organization_id)));
drop policy if exists "event member read" on public.job_events; create policy "event member read" on public.job_events for select using(exists(select 1 from public.jobs where id=job_id and public.is_org_member(organization_id)));

-- NOTE: the hardened claim_qrouter_jobs() lives further down, immediately after
-- public.ledger_entries is created — its dispatch guard reads that table, and a
-- `language sql` body is validated at CREATE time, so it cannot be defined here.

create or replace function public.claim_qrouter_poll_jobs(p_limit integer default 25,p_lease_seconds integer default 120)
returns setof public.jobs language sql security definer set search_path=public,pg_temp as $$
  with candidates as (
    select id from public.jobs
    where status in('submitted','processing','cancellation_requested')
      and provider_job_id is not null
      and (lease_expires_at is null or lease_expires_at<=now())
    order by updated_at,created_at
    for update skip locked
    limit greatest(1,least(p_limit,100))
  )
  update public.jobs as job
  set lease_expires_at=now()+make_interval(secs=>greatest(30,p_lease_seconds))
  from candidates where job.id=candidates.id
  returning job.*
$$;
revoke all on function public.claim_qrouter_poll_jobs(integer,integer) from public, anon, authenticated;
grant execute on function public.claim_qrouter_poll_jobs(integer,integer) to service_role;

create or replace function public.finalize_qrouter_job(
  p_job_id uuid,p_status text,p_result jsonb default null,p_error text default null,p_actual_provider_cost numeric default null
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare current_job public.jobs%rowtype;job_quote public.quotes%rowtype;actual_total numeric;balance numeric;
begin
  if p_status not in('completed','failed','cancelled')then raise exception 'invalid terminal status';end if;
  select * into current_job from public.jobs where id=p_job_id for update;
  if not found then raise exception 'job not found';end if;
  if current_job.status in('completed','failed','cancelled')then return false;end if;
  select * into job_quote from public.quotes where id=current_job.quote_id;
  update public.jobs set status=p_status,result=case when p_status='completed' then p_result else null end,error=case when p_error is null then null else jsonb_build_object('message',p_error) end,lease_expires_at=null,execution_deadline_at=null,timeout_failover_pending=false,updated_at=now(),completed_at=now() where id=p_job_id;
  insert into public.webhook_deliveries(endpoint_id,job_id,event_type,payload)
  select endpoint.id,p_job_id,'job.'||p_status,jsonb_build_object('id','evt_'||replace(gen_random_uuid()::text,'-',''),'type','job.'||p_status,'created',now(),'data',jsonb_build_object('object',jsonb_build_object('id',p_job_id,'organization_id',current_job.organization_id,'status',p_status,'selected_backend_id',current_job.selected_backend_id,'result',case when p_status='completed' then (coalesce(p_result,'{}'::jsonb) - 'source' - 'payload' #- '{metadata,providerResult}') else null end,'error',case when p_error is null then null else jsonb_build_object('message',p_error) end,'created_at',current_job.created_at,'completed_at',now())))
  from public.webhook_endpoints endpoint where endpoint.organization_id=current_job.organization_id and endpoint.enabled=true;
  if job_quote.id is not null and current_job.status in('funds_reserved','queued','dispatching','submitted','processing','cancellation_requested') then
    if p_status='completed' then
      actual_total=case when p_actual_provider_cost is null then job_quote.total else least(job_quote.total,greatest(0,job_quote.total-job_quote.provider_cost+p_actual_provider_cost)) end;
      update public.credit_accounts set available=available+greatest(job_quote.total-actual_total,0),reserved=greatest(reserved-job_quote.total,0),updated_at=now() where organization_id=current_job.organization_id returning available into balance;
      insert into public.ledger_entries(organization_id,job_id,type,amount,balance_after,metadata)values(current_job.organization_id,p_job_id,'charge',-actual_total,balance,jsonb_build_object('reserved',job_quote.total));
    else
      update public.credit_accounts set available=available+job_quote.total,reserved=greatest(reserved-job_quote.total,0),updated_at=now() where organization_id=current_job.organization_id returning available into balance;
      insert into public.ledger_entries(organization_id,job_id,type,amount,balance_after)values(current_job.organization_id,p_job_id,'release',job_quote.total,balance);
    end if;
  end if;
  if current_job.group_id is not null then
    update public.execution_groups as execution_group
    set status=case
          when exists(select 1 from public.jobs where group_id=current_job.group_id and status in('created','analyzing','quoted','funds_reserved','queued','dispatching','submitted','processing','cancellation_requested')) then 'running'
          when exists(select 1 from public.jobs where group_id=current_job.group_id and status='awaiting_payment') then 'awaiting_payment'
          when exists(select 1 from public.jobs where group_id=current_job.group_id and status='completed') then 'completed'
          when exists(select 1 from public.jobs where group_id=current_job.group_id and status='failed') then 'failed'
          else 'cancelled'
        end,
        error=case when exists(select 1 from public.jobs where group_id=current_job.group_id and status='failed') and not exists(select 1 from public.jobs where group_id=current_job.group_id and status='completed') then jsonb_build_object('message','All execution targets failed.') else null end,
        completed_at=case when not exists(select 1 from public.jobs where group_id=current_job.group_id and status in('created','analyzing','quoted','awaiting_payment','funds_reserved','queued','dispatching','submitted','processing','cancellation_requested')) then now() else null end,
        updated_at=now()
    where execution_group.id=current_job.group_id;
  end if;
  return true;
end$$;
revoke all on function public.finalize_qrouter_job(uuid,text,jsonb,text,numeric) from public, anon, authenticated;
grant execute on function public.finalize_qrouter_job(uuid,text,jsonb,text,numeric) to service_role;

-- Cancellation releases funds only while no provider holds the job. The check
-- and the release share one row lock, so a dispatch claim cannot land between
-- them. 'submitting' and 'changed' leave the job and funds alone.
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
revoke all on function public.cancel_qrouter_job(uuid,uuid) from public, anon, authenticated;
grant execute on function public.cancel_qrouter_job(uuid,uuid) to service_role;

create table if not exists public.artifacts (
  id uuid primary key default gen_random_uuid(), job_id uuid not null references public.jobs(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check(kind in('source','transpiled','result')), storage_path text not null,
  content_type text not null, size_bytes bigint, sha256 text, encrypted boolean not null default true,
  created_at timestamptz not null default now(), unique(job_id,kind)
);
alter table public.artifacts enable row level security;
drop policy if exists "artifact member read" on public.artifacts; create policy "artifact member read" on public.artifacts for select using(public.is_org_member(organization_id));

create table if not exists public.credit_accounts (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  currency text not null default 'usd', available numeric(14,6) not null default 0,
  reserved numeric(14,6) not null default 0, updated_at timestamptz not null default now(), check(available>=0 and reserved>=0)
);
create table if not exists public.ledger_entries (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete set null, type text not null check(type in('purchase','reserve','release','charge','refund','adjustment')),
  amount numeric(14,6) not null, balance_after numeric(14,6) not null, external_id text,
  metadata jsonb not null default '{}', created_at timestamptz not null default now()
);
create unique index if not exists ledger_external_unique on public.ledger_entries(external_id) where external_id is not null;
-- Supports the reservation guard in claim_qrouter_jobs() below.
create index if not exists ledger_entries_reserve_job_idx on public.ledger_entries(job_id) where type='reserve';
create index if not exists ledger_entries_reserve_group_idx on public.ledger_entries((metadata->>'group_id')) where type='reserve';
alter table public.credit_accounts enable row level security; alter table public.ledger_entries enable row level security;
drop policy if exists "credit member read" on public.credit_accounts; create policy "credit member read" on public.credit_accounts for select using(public.is_org_member(organization_id));
drop policy if exists "ledger member read" on public.ledger_entries; create policy "ledger member read" on public.ledger_entries for select using(public.is_org_member(organization_id));

-- Defence in depth for the dropped jobs INSERT policy: selecting dispatch
-- candidates on status alone meant a hand-inserted row went to a real provider
-- and was never charged (finalize_qrouter_job only bills when a quote is
-- attached). A job is now claimable only if it carries a quote AND credits were
-- actually reserved for it. v1 reserves per job (queue_job_with_quote,
-- requeue_awaiting_payment_jobs); v2 reserves once per execution group
-- (queue_execution_group_with_quotes), so both shapes are accepted.
create or replace function public.claim_qrouter_jobs(p_limit integer default 25,p_lease_seconds integer default 120)
returns setof public.jobs language sql security definer set search_path=public,pg_temp as $$
  with candidates as (
    select job.id from public.jobs job
    where ((job.status='queued' and job.next_attempt_at<=now())
        or (job.status='dispatching' and job.lease_expires_at<=now()))
      and job.quote_id is not null
      and exists(
        select 1 from public.ledger_entries entry
        where entry.type='reserve'
          and (entry.job_id=job.id
            or (job.group_id is not null and entry.metadata->>'group_id'=job.group_id::text))
      )
    order by job.next_attempt_at,job.created_at
    for update skip locked
    limit greatest(1,least(p_limit,100))
  )
  update public.jobs as job
  set status='dispatching',lease_expires_at=now()+make_interval(secs=>greatest(30,p_lease_seconds)),updated_at=now()
  from candidates where job.id=candidates.id
  returning job.*
$$;
revoke all on function public.claim_qrouter_jobs(integer,integer) from public, anon, authenticated;
grant execute on function public.claim_qrouter_jobs(integer,integer) to service_role;

create or replace function public.reserve_job_credits(p_job_id uuid,p_amount numeric) returns void language plpgsql security definer set search_path=public,pg_temp as $$declare o uuid;b numeric;begin select organization_id into o from public.jobs where id=p_job_id;select available into b from public.credit_accounts where organization_id=o for update;if b is null or b<p_amount then raise exception 'insufficient_credits';end if;update public.credit_accounts set available=available-p_amount,reserved=reserved+p_amount,updated_at=now() where organization_id=o;insert into public.ledger_entries(organization_id,job_id,type,amount,balance_after)values(o,p_job_id,'reserve',-p_amount,b-p_amount);end$$;
create or replace function public.settle_job_credits(p_job_id uuid,p_reserved numeric,p_actual numeric) returns void language plpgsql security definer set search_path=public,pg_temp as $$declare o uuid;b numeric;begin select organization_id into o from public.jobs where id=p_job_id;update public.credit_accounts set available=available+greatest(p_reserved-p_actual,0),reserved=greatest(reserved-p_reserved,0),updated_at=now() where organization_id=o returning available into b;insert into public.ledger_entries(organization_id,job_id,type,amount,balance_after)values(o,p_job_id,'charge',-p_actual,b);end$$;
create or replace function public.release_job_credits(p_job_id uuid,p_amount numeric) returns void language plpgsql security definer set search_path=public,pg_temp as $$declare o uuid;b numeric;begin select organization_id into o from public.jobs where id=p_job_id;update public.credit_accounts set available=available+p_amount,reserved=greatest(reserved-p_amount,0),updated_at=now() where organization_id=o returning available into b;insert into public.ledger_entries(organization_id,job_id,type,amount,balance_after)values(o,p_job_id,'release',p_amount,b);end$$;
create or replace function public.add_credits(p_organization_id uuid,p_amount numeric,p_external_id text,p_metadata jsonb default '{}') returns void language plpgsql security definer set search_path=public,pg_temp as $$declare b numeric;begin if exists(select 1 from public.ledger_entries where external_id=p_external_id)then return;end if;update public.credit_accounts set available=available+p_amount,updated_at=now() where organization_id=p_organization_id returning available into b;insert into public.ledger_entries(organization_id,type,amount,balance_after,external_id,metadata)values(p_organization_id,'purchase',p_amount,b,p_external_id,p_metadata);end$$;

-- Credit-mutating security-definer functions must never be callable through
-- PostgREST by end users; only the service role may execute them.
revoke all on function public.reserve_job_credits(uuid,numeric) from public, anon, authenticated;
grant execute on function public.reserve_job_credits(uuid,numeric) to service_role;
revoke all on function public.settle_job_credits(uuid,numeric,numeric) from public, anon, authenticated;
grant execute on function public.settle_job_credits(uuid,numeric,numeric) to service_role;
revoke all on function public.release_job_credits(uuid,numeric) from public, anon, authenticated;
grant execute on function public.release_job_credits(uuid,numeric) to service_role;
revoke all on function public.add_credits(uuid,numeric,text,jsonb) from public, anon, authenticated;
grant execute on function public.add_credits(uuid,numeric,text,jsonb) to service_role;

-- Atomically stores a quote, reserves credits, and queues the job. On
-- insufficient balance the job parks as awaiting_payment (quote kept) in the
-- same transaction, so a crash can never strand a half-transitioned job.
create or replace function public.queue_job_with_quote(
  p_job_id uuid,p_provider_cost numeric,p_transpiler_fee numeric,p_platform_fee numeric,
  p_total numeric,p_rate_snapshot jsonb,p_expires_at timestamptz
) returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare current_job public.jobs%rowtype;new_quote_id uuid;balance numeric;
begin
  select * into current_job from public.jobs where id=p_job_id for update;
  if not found then raise exception 'job not found';end if;
  if current_job.status not in('quoted','awaiting_payment') then return current_job.status;end if;
  insert into public.quotes(job_id,organization_id,provider_cost,transpiler_fee,platform_fee,total,rate_snapshot,expires_at)
  values(p_job_id,current_job.organization_id,p_provider_cost,p_transpiler_fee,p_platform_fee,p_total,p_rate_snapshot,p_expires_at)
  returning id into new_quote_id;
  update public.jobs set quote_id=new_quote_id,updated_at=now() where id=p_job_id;
  select available into balance from public.credit_accounts where organization_id=current_job.organization_id for update;
  if balance is null or balance<p_total then
    update public.jobs set status='awaiting_payment',error=jsonb_build_object('message','Add credits before running this task.'),updated_at=now() where id=p_job_id;
    insert into public.job_events(job_id,type,from_status,to_status,payload)values(p_job_id,'job.awaiting_payment',current_job.status,'awaiting_payment',jsonb_build_object('total',p_total));
    return 'awaiting_payment';
  end if;
  update public.credit_accounts set available=available-p_total,reserved=reserved+p_total,updated_at=now() where organization_id=current_job.organization_id;
  insert into public.ledger_entries(organization_id,job_id,type,amount,balance_after)values(current_job.organization_id,p_job_id,'reserve',-p_total,balance-p_total);
  insert into public.job_events(job_id,type,from_status,to_status,payload)values(p_job_id,'credits.reserved',current_job.status,'funds_reserved',jsonb_build_object('amount',p_total));
  update public.jobs set status='queued',error=null,next_attempt_at=now(),updated_at=now() where id=p_job_id;
  insert into public.job_events(job_id,type,from_status,to_status,payload)values(p_job_id,'job.queued','funds_reserved','queued','{}');
  return 'queued';
end$$;
revoke all on function public.queue_job_with_quote(uuid,numeric,numeric,numeric,numeric,jsonb,timestamptz) from public, anon, authenticated;
grant execute on function public.queue_job_with_quote(uuid,numeric,numeric,numeric,numeric,jsonb,timestamptz) to service_role;

-- V2 submits a parent job with several independent executions. Quote and
-- reserve their aggregate maximum in one transaction so a comparison can
-- never start only some executions because a balance changed mid-request.
create or replace function public.queue_execution_group_with_quotes(
  p_group_id uuid,p_quotes jsonb
) returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare current_group public.execution_groups%rowtype;required_total numeric;balance numeric;execution_count integer;quote_count integer;
begin
  select * into current_group from public.execution_groups where id=p_group_id for update;
  if not found then raise exception 'execution group not found';end if;
  if current_group.status in('completed','failed','cancelled') then return current_group.status;end if;
  select count(*) into execution_count from public.jobs where group_id=p_group_id and status in('quoted','awaiting_payment');
  select count(*) into quote_count from jsonb_to_recordset(p_quotes) as input(job_id uuid,provider_cost numeric,transpiler_fee numeric,platform_fee numeric,total numeric,rate_snapshot jsonb,expires_at timestamptz);
  -- Nothing pending (every execution was cancelled) is not an error. Raising
  -- here used to wedge the caller's whole batch, so report the status instead.
  if execution_count=0 then return current_group.status;end if;
  if quote_count<>execution_count then raise exception 'every pending execution requires one quote';end if;
  if exists(
    select 1 from jsonb_to_recordset(p_quotes) as input(job_id uuid,provider_cost numeric,transpiler_fee numeric,platform_fee numeric,total numeric,rate_snapshot jsonb,expires_at timestamptz)
    where not exists(select 1 from public.jobs where id=input.job_id and group_id=p_group_id and status in('quoted','awaiting_payment'))
  ) then raise exception 'quote execution does not belong to group';end if;
  select coalesce(sum(total),0) into required_total from jsonb_to_recordset(p_quotes) as input(job_id uuid,provider_cost numeric,transpiler_fee numeric,platform_fee numeric,total numeric,rate_snapshot jsonb,expires_at timestamptz);
  insert into public.quotes(job_id,organization_id,provider_cost,transpiler_fee,platform_fee,total,rate_snapshot,expires_at)
    select input.job_id,current_group.organization_id,input.provider_cost,input.transpiler_fee,input.platform_fee,input.total,input.rate_snapshot,input.expires_at
    from jsonb_to_recordset(p_quotes) as input(job_id uuid,provider_cost numeric,transpiler_fee numeric,platform_fee numeric,total numeric,rate_snapshot jsonb,expires_at timestamptz)
    on conflict(job_id) do update set provider_cost=excluded.provider_cost,transpiler_fee=excluded.transpiler_fee,platform_fee=excluded.platform_fee,total=excluded.total,rate_snapshot=excluded.rate_snapshot,expires_at=excluded.expires_at;
  update public.jobs job set quote_id=quote.id,updated_at=now() from public.quotes quote where quote.job_id=job.id and job.group_id=p_group_id and job.status in('quoted','awaiting_payment');
  select available into balance from public.credit_accounts where organization_id=current_group.organization_id for update;
  if balance is null or balance<required_total then
    update public.jobs set status='awaiting_payment',error=jsonb_build_object('message','Add credits before running this task.'),updated_at=now() where group_id=p_group_id and status in('quoted','awaiting_payment');
    update public.execution_groups set status='awaiting_payment',error=jsonb_build_object('message','Add credits before running this task.'),updated_at=now() where id=p_group_id;
    return 'awaiting_payment';
  end if;
  update public.credit_accounts set available=available-required_total,reserved=reserved+required_total,updated_at=now() where organization_id=current_group.organization_id;
  insert into public.ledger_entries(organization_id,type,amount,balance_after,metadata) values(current_group.organization_id,'reserve',-required_total,balance-required_total,jsonb_build_object('group_id',p_group_id));
  update public.jobs set status='queued',error=null,next_attempt_at=now(),updated_at=now() where group_id=p_group_id and status in('quoted','awaiting_payment');
  update public.execution_groups set status='running',error=null,updated_at=now() where id=p_group_id;
  return 'queued';
end$$;
revoke all on function public.queue_execution_group_with_quotes(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.queue_execution_group_with_quotes(uuid,jsonb) to service_role;

-- Unparks awaiting_payment execution groups after credits arrive.
--
-- Two wedges used to live here. The quote aggregate covered EVERY job in the
-- group while queue_execution_group_with_quotes counts only pending ones, so
-- cancelling a single execution made the counts diverge permanently and the
-- resulting exception propagated out through src/lib/qrouter/credits.ts and
-- blocked unparking for every other job in the organization. Both queries are
-- now filtered to the same statuses, and each group runs inside its own
-- exception block so one bad group can never abort the batch.
create or replace function public.requeue_awaiting_payment_execution_groups(p_organization_id uuid,p_limit integer default 20)
returns table(group_id uuid,outcome text) language plpgsql security definer set search_path=public,pg_temp as $$
declare parked public.execution_groups%rowtype;group_quotes jsonb;group_outcome text;balance_exhausted boolean:=false;
begin
  for parked in
    select * from public.execution_groups where organization_id=p_organization_id and status='awaiting_payment'
    order by created_at limit greatest(1,least(p_limit,100)) for update skip locked
  loop
    begin
      select jsonb_agg(jsonb_build_object('job_id',quote.job_id,'provider_cost',quote.provider_cost,'transpiler_fee',quote.transpiler_fee,'platform_fee',quote.platform_fee,'total',quote.total,'rate_snapshot',quote.rate_snapshot,'expires_at',quote.expires_at))
      into group_quotes from public.quotes quote join public.jobs job on job.id=quote.job_id
      where job.group_id=parked.id and job.status in('quoted','awaiting_payment');
      if group_quotes is null or exists(
        select 1 from public.quotes quote join public.jobs job on job.id=quote.job_id
        where job.group_id=parked.id and job.status in('quoted','awaiting_payment') and quote.expires_at<=now()
      ) then
        group_outcome='quote_expired';
      else
        group_outcome=public.queue_execution_group_with_quotes(parked.id,group_quotes);
      end if;
    exception when others then
      -- Contained: the failed group rolls back to its parked state and the
      -- remaining groups still get their turn.
      group_outcome='error';
      raise warning 'requeue_awaiting_payment_execution_groups: group % failed: %',parked.id,sqlerrm;
    end;
    group_id=parked.id;outcome=group_outcome;return next;
    if group_outcome='awaiting_payment' then balance_exhausted=true;end if;
    exit when balance_exhausted;
  end loop;
end$$;
revoke all on function public.requeue_awaiting_payment_execution_groups(uuid,integer) from public, anon, authenticated;
grant execute on function public.requeue_awaiting_payment_execution_groups(uuid,integer) to service_role;

-- Unparks awaiting_payment jobs (oldest first) after credits arrive. Jobs whose
-- quote expired are reported so the caller can reprice and requeue them.
create or replace function public.requeue_awaiting_payment_jobs(p_organization_id uuid,p_limit integer default 20)
returns table(job_id uuid,outcome text) language plpgsql security definer set search_path=public,pg_temp as $$
declare parked record;job_quote public.quotes%rowtype;balance numeric;
begin
  for parked in
    select * from public.jobs
    where organization_id=p_organization_id and status='awaiting_payment' and group_id is null
    order by created_at limit greatest(1,least(p_limit,100))
    for update skip locked
  loop
    select * into job_quote from public.quotes where id=parked.quote_id;
    if job_quote.id is null or job_quote.expires_at<=now() then
      job_id=parked.id;outcome='quote_expired';return next;continue;
    end if;
    select available into balance from public.credit_accounts where organization_id=p_organization_id for update;
    if balance is null or balance<job_quote.total then
      job_id=parked.id;outcome='insufficient';return next;exit;
    end if;
    update public.credit_accounts set available=available-job_quote.total,reserved=reserved+job_quote.total,updated_at=now() where organization_id=p_organization_id;
    insert into public.ledger_entries(organization_id,job_id,type,amount,balance_after)values(p_organization_id,parked.id,'reserve',-job_quote.total,balance-job_quote.total);
    update public.jobs set status='queued',error=null,next_attempt_at=now(),updated_at=now() where id=parked.id;
    insert into public.job_events(job_id,type,from_status,to_status,payload)values(parked.id,'credits.reserved','awaiting_payment','queued',jsonb_build_object('amount',job_quote.total));
    insert into public.job_events(job_id,type,from_status,to_status,payload)values(parked.id,'job.queued','awaiting_payment','queued','{}');
    job_id=parked.id;outcome='queued';return next;
  end loop;
end$$;
revoke all on function public.requeue_awaiting_payment_jobs(uuid,integer) from public, anon, authenticated;
grant execute on function public.requeue_awaiting_payment_jobs(uuid,integer) to service_role;

create table if not exists public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  url text not null, signing_secret_encrypted text not null, enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.webhook_endpoints add column if not exists signing_secret_encrypted text;
do $$begin
  if exists(select 1 from information_schema.columns where table_schema='public' and table_name='webhook_endpoints' and column_name='secret_hash') then
    alter table public.webhook_endpoints alter column secret_hash drop not null;
  end if;
end$$;
alter table public.webhook_endpoints enable row level security;
drop policy if exists "webhook admin" on public.webhook_endpoints;
drop policy if exists "webhooks: admin all" on public.webhook_endpoints;
drop policy if exists "webhooks: admin read" on public.webhook_endpoints; create policy "webhooks: admin read" on public.webhook_endpoints for select using(public.is_org_admin(organization_id));
revoke insert, update, delete, truncate on public.webhook_endpoints from anon, authenticated;

create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(), endpoint_id uuid not null references public.webhook_endpoints(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete cascade, event_type text not null, response_status integer,
  payload jsonb not null default '{}',attempt integer not null default 0,error text,next_attempt_at timestamptz not null default now(),
  lease_expires_at timestamptz,delivered_at timestamptz,failed_at timestamptz,created_at timestamptz not null default now()
);
alter table public.webhook_deliveries add column if not exists payload jsonb not null default '{}';
alter table public.webhook_deliveries add column if not exists attempt integer not null default 0;
alter table public.webhook_deliveries add column if not exists next_attempt_at timestamptz not null default now();
alter table public.webhook_deliveries add column if not exists lease_expires_at timestamptz;
alter table public.webhook_deliveries add column if not exists failed_at timestamptz;
create index if not exists webhook_delivery_queue_idx on public.webhook_deliveries(delivered_at,failed_at,next_attempt_at);
alter table public.webhook_deliveries enable row level security;
drop policy if exists "delivery member read" on public.webhook_deliveries;
create policy "delivery member read" on public.webhook_deliveries for select using(exists(select 1 from public.webhook_endpoints where id=endpoint_id and public.is_org_member(organization_id)));

create or replace function public.claim_webhook_deliveries(p_limit integer default 25,p_lease_seconds integer default 60)
returns setof public.webhook_deliveries language sql security definer set search_path=public,pg_temp as $$
  with candidates as (
    select id from public.webhook_deliveries where delivered_at is null and failed_at is null and next_attempt_at<=now()
      and (lease_expires_at is null or lease_expires_at<=now()) order by next_attempt_at,created_at
    for update skip locked limit greatest(1,least(p_limit,100))
  )
  update public.webhook_deliveries as delivery set lease_expires_at=now()+make_interval(secs=>greatest(15,p_lease_seconds))
  from candidates where delivery.id=candidates.id returning delivery.*
$$;
revoke all on function public.claim_webhook_deliveries(integer,integer) from public, anon, authenticated;
grant execute on function public.claim_webhook_deliveries(integer,integer) to service_role;

-- Generic fixed-window counter. The old table keyed on api_key_id, which meant
-- the ceiling could not be applied to cookie-authenticated callers (no key) and
-- that N keys bought one organization N x the limit. An opaque text bucket
-- covers organizations, API keys and client IPs with one implementation.
-- Callers: src/lib/security/rate-limit.ts.
create table if not exists public.rate_limit_windows (
  bucket text not null,
  window_start timestamptz not null,
  request_count integer not null default 0,
  primary key(bucket,window_start)
);
alter table public.rate_limit_windows enable row level security;
revoke all on public.rate_limit_windows from anon, authenticated;
create index if not exists rate_limit_windows_sweep_idx on public.rate_limit_windows(window_start);

create or replace function public.consume_rate_limit(p_bucket text,p_limit integer default 120,p_window_seconds integer default 60)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
-- Locals are v_-prefixed on purpose: naming one `window_start` shadows the
-- rate_limit_windows column of the same name, and the ON CONFLICT target below
-- then resolves to neither -- Postgres raises 42702 "column reference is
-- ambiguous". Because consumeRateLimit() fails closed on any error that is not
-- a missing function, that aborts resolvePrincipal and turns every
-- authenticated request into an opaque 500.
declare v_window_seconds integer;v_window_start timestamptz;v_counted integer;
begin
  if p_bucket is null or p_bucket='' then return false;end if;
  v_window_seconds=greatest(1,least(coalesce(p_window_seconds,60),86400));
  v_window_start=to_timestamp(floor(extract(epoch from now())/v_window_seconds)*v_window_seconds);
  insert into public.rate_limit_windows(bucket,window_start,request_count)
  values(left(p_bucket,200),v_window_start,1)
  on conflict(bucket,window_start) do update set request_count=public.rate_limit_windows.request_count+1
  returning request_count into v_counted;
  return v_counted<=greatest(1,p_limit);
end$$;
revoke all on function public.consume_rate_limit(text,integer,integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text,integer,integer) to service_role;

-- Retained so a deploy that still points at the old RPC keeps working. Nothing
-- in the application calls it any more; consume_rate_limit supersedes it.
create table if not exists public.api_rate_windows (
  api_key_id uuid not null references public.api_keys(id) on delete cascade,
  window_start timestamptz not null, request_count integer not null default 0,
  primary key(api_key_id,window_start)
);
alter table public.api_rate_windows enable row level security;
revoke all on public.api_rate_windows from anon, authenticated;

-- The old limiter swept the whole window table on EVERY request. Sweeping is a
-- scheduled job now; the orchestrator cron calls it (or use pg_cron).
create or replace function public.purge_rate_limit_windows(p_older_than interval default interval '1 hour')
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare removed integer;
begin
  delete from public.rate_limit_windows where window_start < now() - p_older_than;
  get diagnostics removed = row_count;
  delete from public.api_rate_windows where window_start < now() - p_older_than;
  return removed;
end$$;
revoke all on function public.purge_rate_limit_windows(interval) from public, anon, authenticated;
grant execute on function public.purge_rate_limit_windows(interval) to service_role;

create or replace function public.consume_api_rate_limit(p_api_key_id uuid,p_limit integer default 120)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare organization uuid;
begin
  select organization_id into organization from public.api_keys where id=p_api_key_id;
  if organization is null then return false;end if;
  -- Deliberately shares the organization bucket with consume_rate_limit so a
  -- mixed-version deploy cannot hand one organization two separate budgets.
  return public.consume_rate_limit('org:'||organization::text,p_limit,60);
end$$;
revoke all on function public.consume_api_rate_limit(uuid,integer) from public, anon, authenticated;
grant execute on function public.consume_api_rate_limit(uuid,integer) to service_role;

-- ════════════════════════════════════════════════════════════════════════════
-- Data lifecycle — circuit release / delete really does purge
-- ════════════════════════════════════════════════════════════════════════════
-- Clearing jobs.source/result/analysis was never enough: the full QASM and the
-- full result survived in job_attempts.request/response (readable by any org
-- member through the "attempt member read" policy), in webhook_deliveries
-- .payload (the whole result is embedded by finalize_qrouter_job), and in
-- job_events.payload. Deleting a circuit was worse — jobs.circuit_id is
-- ON DELETE SET NULL, so the job rows kept the complete source with no link
-- back to the circuit that had supposedly been erased.
--
-- One transaction, called by both release and delete
-- (src/lib/qrouter/v2-service.ts). It does NOT delete the circuit, the
-- execution groups or the jobs: the caller does that afterwards for the delete
-- path, and by then every sensitive column is already zeroed, so a failure
-- halfway through can never leave recoverable circuit data behind.
--
-- Artifact OBJECTS live in Supabase Storage / Vultr object storage and cannot
-- be removed from SQL. The returned job_ids drive deleteJobArtifacts() in the
-- caller, which deletes the encrypted objects and then their metadata rows.
create or replace function public.purge_circuit_data(p_circuit_id uuid,p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare target public.circuits%rowtype;active_groups integer;job_ids uuid[];purged jsonb;
begin
  select * into target from public.circuits
   where id=p_circuit_id and organization_id=p_organization_id for update;
  if not found then return null;end if;

  select count(*) into active_groups from public.execution_groups
   where circuit_id=p_circuit_id and status in('queued','running','awaiting_payment');
  if active_groups>0 then
    raise exception 'circuit_active' using errcode='55006';
  end if;

  -- released_at is stamped BEFORE anything is purged. readCircuit() rejects a
  -- released circuit, so this closes the window in which a concurrent job
  -- creation could copy the source into fresh rows behind the purge.
  --
  -- analysis.normalizedQasm2 is the whole circuit again and analysis is part of
  -- the public circuit resource, so clearing only `source` left the source
  -- readable through GET /api/v2/circuits/{id}. The remaining keys (qubit and
  -- gate counts, depth, complexity) are metrics that cannot rebuild a program.
  update public.circuits
     set released_at=coalesce(released_at,now()),
         source='',
         analysis=(coalesce(analysis,'{}'::jsonb) - 'normalizedQasm2' - 'transpilation' - 'encoding') || jsonb_build_object('released',true),
         updated_at=now()
   where id=p_circuit_id;

  select coalesce(array_agg(id),'{}'::uuid[]) into job_ids from public.jobs
   where circuit_id=p_circuit_id and organization_id=p_organization_id;

  update public.jobs
     set source='',result=null,analysis=jsonb_build_object('released',true),
         route_decision=case when route_decision is null then null else route_decision #- '{encoding,selected_bundle,payload}' end,
         updated_at=now()
   where id=any(job_ids);

  -- request/response hold the submitted program and the raw provider result.
  delete from public.job_attempts where job_id=any(job_ids);

  -- Structure (type/from_status/to_status) is audit data and stays; payload is
  -- the only field that can carry circuit or result content.
  update public.job_events set payload='{}'::jsonb
   where job_id=any(job_ids) and payload<>'{}'::jsonb;

  -- An undelivered payload is dropped rather than posted empty, so the customer
  -- never receives a hollow event for data they asked us to erase.
  update public.webhook_deliveries
     set payload='{}'::jsonb,
         failed_at=case when delivered_at is null and failed_at is null then now() else failed_at end,
         error=case when delivered_at is null and failed_at is null then 'payload_purged' else error end,
         lease_expires_at=null
   where job_id=any(job_ids);

  purged=jsonb_build_object(
    'circuit_id',p_circuit_id,
    'job_ids',to_jsonb(job_ids),
    'jobs',coalesce(array_length(job_ids,1),0),
    'released_at',(select released_at from public.circuits where id=p_circuit_id)
  );
  return purged;
end$$;
revoke all on function public.purge_circuit_data(uuid,uuid) from public, anon, authenticated;
grant execute on function public.purge_circuit_data(uuid,uuid) to service_role;

-- Retention automation for circuits.expires_at, which was defined, returned in
-- API responses and never enforced. Returns the circuits it purged so the
-- caller can drop their artifact objects.
create or replace function public.purge_expired_circuits(p_limit integer default 50)
returns table(circuit_id uuid,organization_id uuid,job_ids jsonb)
language plpgsql security definer set search_path=public,pg_temp as $$
declare expired record;purged jsonb;
begin
  for expired in
    select circuit.id,circuit.organization_id from public.circuits circuit
     where circuit.released_at is null and circuit.expires_at is not null and circuit.expires_at<=now()
       and not exists(
         select 1 from public.execution_groups grp
          where grp.circuit_id=circuit.id and grp.status in('queued','running','awaiting_payment')
       )
     order by circuit.expires_at
     limit greatest(1,least(p_limit,500))
  loop
    begin
      purged=public.purge_circuit_data(expired.id,expired.organization_id);
      if purged is null then continue;end if;
      circuit_id=expired.id;organization_id=expired.organization_id;job_ids=purged->'job_ids';
      return next;
    exception when others then
      raise warning 'purge_expired_circuits: circuit % failed: %',expired.id,sqlerrm;
    end;
  end loop;
end$$;
revoke all on function public.purge_expired_circuits(integer) from public, anon, authenticated;
grant execute on function public.purge_expired_circuits(integer) to service_role;

-- ════════════════════════════════════════════════════════════════════════════
-- GDPR / account erasure
-- ════════════════════════════════════════════════════════════════════════════
-- Erases or anonymises everything that identifies a person while keeping the
-- financial record that has to be retained: credit_accounts, ledger_entries and
-- quotes carry no personal data once user ids are detached, and they are joined
-- by organization_id, not by user.
--
-- Run this FIRST, then delete the auth.users row (Supabase dashboard, or
-- supabase.auth.admin.deleteUser). Deleting the auth row is deliberately not
-- done here: it belongs to the auth schema and wants an explicit operator
-- action. Until organizations.created_by was made ON DELETE SET NULL (top of
-- this file) that delete could not succeed at all.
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
revoke all on function public.erase_user_personal_data(uuid) from public, anon, authenticated;
grant execute on function public.erase_user_personal_data(uuid) to service_role;

-- A new account receives a personal workspace and a small starting balance.
--
-- The grant is recorded in the ledger rather than written straight onto the
-- balance, so no organization can hold credits that no ledger row explains.
-- Signup itself is gated by enforce_email_allowlist() (schema.sql), so this is
-- not an open faucet today — but if self-serve signup is ever enabled, this
-- grant becomes free quantum compute per throwaway email and must be gated or
-- dropped at the same time.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare o uuid;welcome_credits numeric:=10;balance numeric;
begin
  insert into public.profiles(id,email,full_name)
  values(new.id,new.email,coalesce(new.raw_user_meta_data->>'full_name',split_part(coalesce(new.email,''),'@',1)))
  on conflict(id) do nothing;
  insert into public.organizations(name,slug,created_by)
  values(coalesce(new.raw_user_meta_data->>'full_name','Personal')||'''s workspace','ws-'||replace(new.id::text,'-',''),new.id)
  returning id into o;
  insert into public.organization_members values(o,new.id,'owner',now());
  insert into public.credit_accounts(organization_id,available) values(o,welcome_credits)
  returning available into balance;
  insert into public.ledger_entries(organization_id,type,amount,balance_after,external_id,metadata)
  values(o,'adjustment',welcome_credits,balance,'welcome:'||o::text,jsonb_build_object('reason','signup grant'))
  on conflict do nothing;
  return new;
end$$;

-- Backfill workspaces for accounts created by the original private QCI app.
do $$declare p record;o uuid;begin
  for p in select profiles.id,profiles.email from public.profiles where not exists(select 1 from public.organization_members where user_id=profiles.id)
  loop
    insert into public.organizations(name,slug,created_by) values(coalesce(split_part(p.email,'@',1),'Personal')||'''s workspace','ws-'||replace(p.id::text,'-',''),p.id) returning id into o;
    insert into public.organization_members(organization_id,user_id,role) values(o,p.id,'owner');
    insert into public.credit_accounts(organization_id,available) values(o,10);
  end loop;
end$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('qrouter-artifacts','qrouter-artifacts',false,10485760,array['text/plain','application/json']) on conflict(id)do nothing;
drop policy if exists "artifact object read" on storage.objects;
create policy "artifact object read" on storage.objects for select to authenticated using(bucket_id='qrouter-artifacts' and public.is_org_member(((storage.foldername(name))[1])::uuid));

-- ── Write access ────────────────────────────────────────────────────────────
-- The application writes these tables with the service role. Browser roles keep
-- the read access granted by the policies above.
revoke insert, update, delete, truncate on
  public.jobs, public.circuits, public.execution_groups, public.quotes, public.job_attempts,
  public.job_events, public.artifacts, public.credit_accounts, public.ledger_entries,
  public.backends, public.provider_health, public.webhook_deliveries, public.rate_limit_windows,
  public.api_rate_windows
from anon, authenticated;

-- What a provider actually billed, when that is only known after the run.
create table if not exists public.provider_usage_reconciliation (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  status text not null check(status in ('pending','confirmed')),
  estimated_provider_cost numeric check(estimated_provider_cost >= 0),
  actual_provider_cost numeric check(actual_provider_cost >= 0),
  accepted_total numeric not null check(accepted_total >= 0),
  customer_charge_ceiling numeric not null check(customer_charge_ceiling >= 0),
  evidence jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  check ((status = 'pending' and actual_provider_cost is null)
      or (status = 'confirmed' and actual_provider_cost is not null)),
  check (customer_charge_ceiling <= accepted_total)
);
create index if not exists provider_usage_org_idx on public.provider_usage_reconciliation(organization_id);
alter table public.provider_usage_reconciliation enable row level security;
drop policy if exists provider_usage_org_read on public.provider_usage_reconciliation;
create policy provider_usage_org_read on public.provider_usage_reconciliation for select to authenticated
  using (public.is_org_member(organization_id));
revoke all on public.provider_usage_reconciliation from anon, authenticated;
grant select on public.provider_usage_reconciliation to authenticated;
grant all on public.provider_usage_reconciliation to service_role;
