alter table public.airport_localized_names
  add column if not exists is_preferred boolean not null default false;
create index if not exists airport_localized_names_preferred_idx
  on public.airport_localized_names (airport_id, is_preferred desc);
