create table if not exists public.airport_catalog_imports (
  id smallint primary key default 1 check (id = 1),
  status text not null default 'pending' check (status in ('pending','running','completed','failed')),
  processed_count integer not null default 0,
  source text not null default 'OurAirports',
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.airport_catalog_imports enable row level security;
revoke all on table public.airport_catalog_imports from anon, authenticated;
