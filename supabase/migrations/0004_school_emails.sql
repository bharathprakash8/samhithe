-- Emails to schools: written by the sales team (Google AI helps), approved by an admin, sent from Nidhi's Gmail at the chosen time.
create extension if not exists pg_net;
create table if not exists public.school_emails (
  id uuid primary key default gen_random_uuid(),
  school_key text not null,
  to_email text not null, to_name text not null default '',
  subject text not null default '', body text not null default '',
  context text not null default '',                 -- what the writer told Google AI
  status text not null default 'draft' check (status in ('draft','pending','back','approved','sending','sent','failed','cancelled')),
  send_at timestamptz,                              -- null: as soon as it is approved
  note text not null default '',                    -- the approver's comment when it is sent back
  version integer not null default 1,               -- goes up with every change, so nobody approves text they haven't seen
  created_by text not null default '', created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  approved_by text not null default '', approved_at timestamptz,
  claimed_at timestamptz, sent_at timestamptz, gmail_id text not null default '', error text not null default ''
);
create index if not exists school_emails_due on public.school_emails (send_at) where status in ('approved','sending');
create index if not exists school_emails_school on public.school_emails (school_key);
create table if not exists public.push_devices (
  endpoint text primary key, username text not null references public.staff_users(username) on delete cascade,
  p256dh text not null, auth text not null, created_at timestamptz not null default now()
);
alter table public.school_emails enable row level security;
alter table public.push_devices enable row level security;
revoke all on public.school_emails, public.push_devices from anon, authenticated;
grant select, insert, update, delete on public.school_emails, public.push_devices to service_role;

-- Every minute: if an approved email is due, wake the server. The key is made here and kept only in the locked settings table.
insert into public.app_settings (key, value) values ('tick', jsonb_build_object('key', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))) on conflict (key) do nothing;
create or replace function public.email_tick() returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.school_emails where (status = 'approved' and coalesce(send_at, now()) <= now()) or (status = 'sending' and claimed_at < now() - interval '10 minutes')) then
    perform net.http_post(url := 'https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/api', headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object('action', 'emailTick', 'key', (select value->>'key' from public.app_settings where key = 'tick')), timeout_milliseconds := 50000);
  end if;
end $$;
revoke execute on function public.email_tick() from public, anon, authenticated;
select cron.schedule('samhithe-school-emails', '* * * * *', 'select public.email_tick()');
