-- Blog: posts in the pipeline (approval happens in the admin) and cookie-free view counts.
create table if not exists public.blog_posts (
  slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{2,119}$'),
  title text not null,
  page_title text not null default '',
  description text not null default '',
  body text not null default '',
  cta jsonb not null default '{}'::jsonb,
  about text not null default '',
  audience text not null default 'Parents',
  publish_on date,
  status text not null default 'draft' check (status in ('idea','draft','review','approved','hidden')),
  ask text not null default '',        -- one question for Nidhi
  note text not null default '',       -- her comment when a post is sent back
  version integer not null default 1,  -- goes up with every change, so nobody approves text they haven't seen
  created_by text not null default '', created_at timestamptz not null default now(),
  updated_by text not null default '', updated_at timestamptz not null default now(),
  approved_by text not null default '', approved_at timestamptz,
  modified_on date                     -- set when the text changes after the post went live
);
create table if not exists public.blog_views (
  slug text not null, day date not null, source text not null, views integer not null default 0,
  primary key (slug, day, source)
);
alter table public.blog_posts enable row level security;
alter table public.blog_views enable row level security;
revoke all on public.blog_posts, public.blog_views from anon, authenticated;

create or replace function public.blog_hit(p_slug text, p_day date, p_source text) returns void
language sql security invoker set search_path = '' as $$
  insert into public.blog_views (slug, day, source, views) values (p_slug, p_day, p_source, 1)
  on conflict (slug, day, source) do update set views = public.blog_views.views + 1;
$$;
create or replace function public.blog_stats(p_today date) returns table (slug text, total bigint, d7 bigint, d30 bigint, first_day date, sources jsonb, days jsonb)
language sql stable security invoker set search_path = '' as $$
  select v.slug, sum(v.views), coalesce(sum(v.views) filter (where v.day > p_today - 7), 0), coalesce(sum(v.views) filter (where v.day > p_today - 30), 0), min(v.day),
    (select jsonb_object_agg(s.source, s.n) from (select x.source, sum(x.views) n from public.blog_views x where x.slug = v.slug group by x.source) s),
    (select jsonb_object_agg(d.day, d.n) from (select x.day, sum(x.views) n from public.blog_views x where x.slug = v.slug and x.day > p_today - 30 group by x.day) d)
  from public.blog_views v group by v.slug;
$$;
revoke execute on function public.blog_hit(text, date, text), public.blog_stats(date) from public, anon, authenticated;
grant execute on function public.blog_hit(text, date, text), public.blog_stats(date) to service_role;
grant select, insert, update, delete on public.blog_posts, public.blog_views to service_role;
