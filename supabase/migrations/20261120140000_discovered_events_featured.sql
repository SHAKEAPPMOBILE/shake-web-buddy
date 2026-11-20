-- The saved "Find on the web" list now has two layers: the top picks (featured, shown by default) and a wider pool of
-- extras per kind of event, which the type filter reveals. Existing rows are all top picks.
alter table public.discovered_events add column if not exists featured boolean not null default true;
