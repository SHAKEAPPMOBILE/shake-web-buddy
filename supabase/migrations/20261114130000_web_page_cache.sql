-- Shared cache for city-level event lookups (Eventbrite), so many people in one city cost one fetch, not one each.
-- Only the edge functions (service role) read and write it.
create table if not exists public.web_page_cache (
  key text primary key,
  body jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table public.web_page_cache enable row level security;
