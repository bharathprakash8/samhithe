-- Claude connector (MCP) sign-in: OAuth clients, one-time codes and tokens.
-- Only the Edge Functions (service role) touch these tables: RLS on, no policies, no anon/authenticated access.

create table if not exists public.mcp_clients (
  client_id     text primary key,
  client_name   text not null default '',
  redirect_uris jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);

create table if not exists public.mcp_codes (
  code_hash      text primary key,            -- sha256 of the one-time code
  client_id      text not null references public.mcp_clients(client_id) on delete cascade,
  username       text not null references public.staff_users(username) on delete cascade,
  redirect_uri   text not null,
  code_challenge text not null,               -- PKCE S256
  scope          text not null default '',
  resource       text not null default '',
  expires_at     timestamptz not null,
  used           boolean not null default false,
  created_at     timestamptz not null default now()
);

create table if not exists public.mcp_tokens (
  id              uuid primary key default gen_random_uuid(),
  client_id       text not null references public.mcp_clients(client_id) on delete cascade,
  username        text not null references public.staff_users(username) on delete cascade,
  access_hash     text not null unique,       -- sha256 of the access token
  refresh_hash    text unique,                -- sha256 of the current refresh token (rotated on every use)
  access_expires  timestamptz not null,
  refresh_expires timestamptz not null,
  scope           text not null default '',
  created_at      timestamptz not null default now(),
  last_used       timestamptz,
  revoked_at      timestamptz
);
create index if not exists mcp_tokens_username_idx on public.mcp_tokens (username);

alter table public.mcp_clients enable row level security;
alter table public.mcp_codes   enable row level security;
alter table public.mcp_tokens  enable row level security;
revoke all on public.mcp_clients, public.mcp_codes, public.mcp_tokens from anon, authenticated;
grant all on public.mcp_clients, public.mcp_codes, public.mcp_tokens to service_role;
