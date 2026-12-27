-- Website visits and button clicks, as daily totals only. No cookies, no addresses, nothing about a person.
--   visit: someone arrived on the site (label = where from) · view: a page was opened · click: a button (label) · section: part of the home page opened
create table if not exists public.site_counts (
  day date not null, kind text not null check (kind in ('visit','view','click','section')), page text not null, label text not null default '',
  n integer not null default 0, primary key (day, kind, page, label)
);
alter table public.site_counts enable row level security;
revoke all on public.site_counts from anon, authenticated;
create or replace function public.site_hit(p_day date, p_kind text, p_page text, p_label text) returns void
language sql security invoker set search_path = '' as $$
  insert into public.site_counts (day, kind, page, label, n) values (p_day, p_kind, p_page, p_label, 1)
  on conflict (day, kind, page, label) do update set n = public.site_counts.n + 1;
$$;
revoke execute on function public.site_hit(date, text, text, text) from public, anon, authenticated;
grant execute on function public.site_hit(date, text, text, text) to service_role;
grant select, insert, update, delete on public.site_counts to service_role;
