-- Nexo — Esquema PostgreSQL para Supabase
-- Ejecutá este script una vez en Supabase → SQL Editor.
-- Todas las tablas tienen RLS activado sin políticas públicas: solo el backend
-- con SUPABASE_SERVICE_ROLE_KEY puede leer y escribir.

create table if not exists public.nexo_businesses (
  id uuid primary key,
  public_id text not null unique,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_nexo_businesses_public_id
  on public.nexo_businesses (public_id);

create table if not exists public.nexo_users (
  id uuid primary key,
  business_id uuid not null references public.nexo_businesses (id) on delete cascade,
  name text not null,
  email text not null unique,
  salt text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_nexo_users_business_id
  on public.nexo_users (business_id);

create table if not exists public.nexo_sessions (
  token_hash text primary key,
  user_id uuid not null references public.nexo_users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_nexo_sessions_user_id
  on public.nexo_sessions (user_id);

create index if not exists idx_nexo_sessions_expires_at
  on public.nexo_sessions (expires_at);

-- Activar Row Level Security en todas las tablas (bloquea acceso directo desde anon/public)
alter table public.nexo_businesses enable row level security;
alter table public.nexo_users enable row level security;
alter table public.nexo_sessions enable row level security;

-- Revocar acceso a roles públicos y otorgar permisos explícitos al rol del backend (service_role)
revoke all on table public.nexo_businesses, public.nexo_users, public.nexo_sessions from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.nexo_businesses, public.nexo_users, public.nexo_sessions to service_role;
