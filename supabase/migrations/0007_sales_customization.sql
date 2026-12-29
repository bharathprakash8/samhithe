-- Sales > Customization: custom fields on schools, page layouts and automations.
-- The fields, layouts and rules themselves live in app_settings ('sales:custom'), so the nightly backup already includes them.
alter table public.schools add column if not exists custom jsonb not null default '{}'::jsonb;

-- One row each time a rule runs on a school. (rule, school, ref) is unique, so the same reason never runs a rule twice.
create table if not exists public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  rule_id text not null, rule_name text not null default '',
  school_key text not null, ref text not null,
  by_user text not null default '', result text not null default '', ok boolean not null default true,
  at timestamptz not null default now(),
  unique (rule_id, school_key, ref)
);
create index if not exists automation_runs_at on public.automation_runs (at desc);
alter table public.automation_runs enable row level security;
revoke all on public.automation_runs from anon, authenticated;
grant select, insert, update, delete on public.automation_runs to service_role;

-- Every day at 9:00 am India time: run the rules that depend on dates. Uses the same locked key as the email timer.
create or replace function public.automation_tick() returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.app_settings where key = 'sales:custom' and jsonb_path_exists(value, '$.autos[*] ? (@.on == true)')) then
    perform net.http_post(url := 'https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/api', headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object('action', 'autoTick', 'key', (select value->>'key' from public.app_settings where key = 'tick')), timeout_milliseconds := 50000);
  end if;
end $$;
revoke execute on function public.automation_tick() from public, anon, authenticated;
select cron.schedule('samhithe-sales-automations', '30 3 * * *', 'select public.automation_tick()');
