-- Newer Supabase projects no longer give the API roles access to new tables,
-- and the files before this one assume they do. These are the grants the app
-- needs; row level security still decides which rows are visible. On a project
-- that grants automatically this changes nothing. Safe to re-run.

-- The server.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Signed-in and public reads, and the two inboxes updated with a session.
-- api_keys keeps the column grant made earlier. A table a deployment does not
-- have is skipped, and so is one without row level security: a grant there
-- would show every row.
do $do$
declare
  target text;
  fn text;
begin
  foreach target in array array['artifacts','circuits','contact_submissions','credit_accounts','execution_groups',
    'experiment_runs','experiments','github_connections','job_events','jobs','ledger_entries',
    'organization_members','organizations','profiles','projects','provider_usage_reconciliation','qci_factors',
    'qci_index_points','qci_snapshots','quotes','user_reports','webhook_deliveries','webhook_endpoints'] loop
    if exists (select 1 from pg_class where oid = to_regclass('public.' || target) and relrowsecurity) then
      execute format('grant select on table public.%I to authenticated', target);
    end if;
  end loop;
  foreach target in array array['qci_factors','qci_index_points','qci_snapshots'] loop
    if exists (select 1 from pg_class where oid = to_regclass('public.' || target) and relrowsecurity) then
      execute format('grant select on table public.%I to anon', target);
    end if;
  end loop;
  -- The contact inbox: only the read flag.
  if exists (select 1 from pg_class where oid = to_regclass('public.contact_submissions') and relrowsecurity) then
    grant update (read) on table public.contact_submissions to authenticated;
  end if;
  foreach target in array array['user_reports'] loop
    if exists (select 1 from pg_class where oid = to_regclass('public.' || target) and relrowsecurity) then
      execute format('grant update on table public.%I to authenticated', target);
    end if;
  end loop;
  -- Yes/no checks used by the app and inside the policies.
  foreach fn in array array['public.is_admin()','public.is_contact_viewer()','public.is_org_member(uuid)','public.is_org_admin(uuid)'] loop
    if to_regprocedure(fn) is not null then
      execute format('grant execute on function %s to anon, authenticated, service_role', fn);
    end if;
  end loop;
end
$do$;
