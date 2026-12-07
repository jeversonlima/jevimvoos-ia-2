-- Expor o catálogo apenas para leitura via Supabase Data API.
-- A política RLS limita a leitura aos aeroportos ativos.
grant usage on schema public to anon, authenticated;
grant select on table public.airports to anon, authenticated;
alter table public.airports enable row level security;
drop policy if exists "Public can read active airports" on public.airports;
create policy "Public can read active airports"
  on public.airports for select
  to anon, authenticated
  using (is_active = true);
