-- Allow the trusted GitHub Actions importer to read and write localized airport aliases.
-- Keep anon/authenticated read-only; do not grant public write access.
grant select, insert on table public.airport_localized_names to service_role;
grant usage, select on sequence public.airport_localized_names_id_seq to service_role;
