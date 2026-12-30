-- Reservations made on /retreats. No payment is taken here. RLS is on with no
-- policies: only the reserve-retreat edge function (service role) reads or
-- writes, so names, emails and phone numbers are never reachable with the anon key.
create table if not exists public.retreat_reservations (
  id uuid primary key default gen_random_uuid(),
  retreat_slug text not null,
  room text not null check (room in ('shared', 'private')),
  guests integer not null check (guests between 1 and 4),
  name text not null,
  email text not null,
  whatsapp text,
  note text,
  price_per_person_eur integer not null,
  total_eur integer not null,
  status text not null default 'reserved' check (status in ('reserved', 'waitlist', 'cancelled')),
  created_at timestamptz not null default now(),
  unique (retreat_slug, email)
);

alter table public.retreat_reservations enable row level security;
