-- ════════════════════════════════════════════════════════════════════════════
-- QRouter — support requests sent from the console
-- Run after schema.sql and qrouter.sql. Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists public.user_reports (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  email       text,
  category    text not null default 'other'
              check (category in ('bug','billing','provider','account','other')),
  subject     text not null,
  message     text not null,
  status      text not null default 'open'
              check (status in ('open','in_progress','resolved','closed')),
  admin_notes text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists user_reports_created_idx on public.user_reports (created_at desc);
create index if not exists user_reports_user_idx on public.user_reports (user_id, created_at desc);
alter table public.user_reports enable row level security;

-- Written by the server only (/api/support), after access and rate limit checks.
drop policy if exists "reports: insert own" on public.user_reports;
revoke insert, delete, truncate on public.user_reports from anon, authenticated;
revoke update on public.user_reports from anon;

drop policy if exists "reports: read own" on public.user_reports;
create policy "reports: read own"
  on public.user_reports for select
  to authenticated
  using (auth.uid() = user_id);

alter table public.user_reports drop constraint if exists user_reports_length_check;
alter table public.user_reports add constraint user_reports_length_check check (
  char_length(subject) <= 200
  and char_length(message) <= 5000
  and char_length(coalesce(admin_notes, '')) <= 5000
  and char_length(coalesce(email, '')) <= 320
) not valid;
