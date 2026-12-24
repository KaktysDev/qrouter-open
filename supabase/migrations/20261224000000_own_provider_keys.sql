-- Own provider keys (IonQ, IBM) and the switch for this deployment's hardware.
--
-- Additive and safe to run more than once. Both tables are server-only: the
-- browser roles get no access at all, so keys and entitlements can only be read
-- or changed by the application with the service role.

begin;

create table if not exists public.provider_credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null check (provider in ('ionq', 'ibm')),
  -- AES-256-GCM, bound to (organization_id, provider). Never returned by the API.
  secret_encrypted text not null,
  last4 text not null,
  -- Non-secret settings and what the provider reported at verification time.
  config jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  verified_at timestamptz,
  unique (organization_id, provider)
);
create index if not exists provider_credentials_created_by_idx on public.provider_credentials(created_by);
alter table public.provider_credentials enable row level security;
revoke all on public.provider_credentials from anon, authenticated;
grant all on public.provider_credentials to service_role;

-- A workspace may run on the deployment's own hardware accounts only when this
-- row says so AND the server has QROUTER_PLATFORM_HARDWARE=on. Credits still apply.
create table if not exists public.platform_hardware_access (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  enabled boolean not null default false,
  note text,
  updated_at timestamptz not null default now()
);
alter table public.platform_hardware_access enable row level security;
revoke all on public.platform_hardware_access from anon, authenticated;
grant all on public.platform_hardware_access to service_role;

-- Jobs reference machines by id, so the machines added with own keys need rows.
-- Older rows stay: earlier jobs still point at them.
insert into public.backends(id, provider, display_name, kind, qubits, native_gates, queue_seconds, fidelity, reliability) values
  ('ibm-fez', 'ibm', 'IBM Fez', 'qpu', 156, array['id','rz','sx','x','cz','measure'], 780, 0.992, 0.975),
  ('ionq-simulator', 'ionq', 'IonQ Simulator', 'simulator', 29, array['gpi','gpi2','ms'], 30, 1, 0.99),
  ('ionq-forte-1', 'ionq', 'IonQ Forte 1', 'qpu', 36, array['gpi','gpi2','zz'], 1200, 0.996, 0.96)
on conflict (id) do nothing;

commit;
