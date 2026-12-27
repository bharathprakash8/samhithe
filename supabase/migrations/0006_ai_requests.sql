-- "Write with my Claude": the admin opens the person's own Claude with a request code; Claude sends the finished text back here
-- through the Samhithe connector, and the waiting form picks it up. Rows are removed after a day.
create table if not exists public.ai_requests (
  id text primary key check (id ~ '^[a-z0-9]{12}$'),
  username text not null references public.staff_users(username) on delete cascade,
  kind text not null check (kind in ('email','post')),
  answer text not null default '',
  answered_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists ai_requests_user on public.ai_requests (username, created_at);
alter table public.ai_requests enable row level security;
revoke all on public.ai_requests from anon, authenticated;
grant select, insert, update, delete on public.ai_requests to service_role;
