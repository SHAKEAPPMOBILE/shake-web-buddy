-- "Venue crawler": cultural spaces (theatres, museums, galleries, arts centres, music venues, community centres…) found
-- in OpenStreetMap, whose own websites are read for upcoming events. Many of these places never list on Luma, Meetup or
-- Eventbrite. Everything here is public data and free to read; only the edge functions (service role) touch it.

-- One row per city area we have listed venues for (a ~10 km grid cell of the city centre).
create table if not exists public.cultural_venue_cities (
  key text primary key,
  city text,
  lat double precision not null,
  lng double precision not null,
  tz text,
  listed_at timestamptz,          -- when the venue list was last read from OpenStreetMap
  list_tried_at timestamptz,      -- when listing was last attempted (a failed listing is retried every few hours)
  last_run_at timestamptz,        -- when venue websites were last crawled for this area
  active_at timestamptz not null default now()  -- when a person last asked for this area
);

create table if not exists public.cultural_venues (
  id text primary key,            -- OpenStreetMap element, e.g. n123, w456
  city_key text references public.cultural_venue_cities(key) on delete cascade,
  name text not null,
  kind text not null,             -- theatre, museum, gallery, arts_centre, music_venue, …
  website text not null,
  lat double precision,
  lng double precision,
  address text,
  events_url text,                -- the page that gave events last time, so the next visit goes straight there
  strategy text,                  -- jsonld | ics | tribe | detail
  status text,                    -- ok | empty | unreachable | robots
  event_count int not null default 0,
  fail_count int not null default 0,
  last_crawled_at timestamptz,
  next_crawl_at timestamptz not null default now()
);
create index if not exists cultural_venues_city_due on public.cultural_venues (city_key, next_crawl_at);
create index if not exists cultural_venues_geo on public.cultural_venues (lat, lng);

create table if not exists public.cultural_venue_events (
  venue_id text not null references public.cultural_venues(id) on delete cascade,
  uid text not null,
  title text not null,
  description text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  url text not null,
  image_url text,
  address text,
  venue text,                     -- where this event is, when the page says (a venue's page can list shows held elsewhere)
  primary key (venue_id, uid, starts_at)
);
create index if not exists cultural_venue_events_start on public.cultural_venue_events (starts_at);

alter table public.cultural_venue_cities enable row level security;
alter table public.cultural_venues enable row level security;
alter table public.cultural_venue_events enable row level security;

alter table public.cultural_venue_cities add column if not exists list_tried_at timestamptz;
