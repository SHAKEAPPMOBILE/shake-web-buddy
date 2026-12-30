-- Discount codes for /retreats, managed from the Retreats tab in /admin.
-- Never add a real code to this file: the repository is public.
-- Like retreat_reservations: RLS on, no policies, edge functions only.
create table if not exists public.retreat_codes (
  code text primary key check (code = upper(code) and code ~ '^[A-Z0-9_-]{3,30}$'),
  percent_off integer not null check (percent_off between 1 and 100),
  -- How many people can use it in total. Null means no limit.
  max_people integer check (max_people > 0),
  -- Who it was given to, for affiliates.
  label text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.retreat_codes enable row level security;

alter table public.retreat_reservations
  add column if not exists code text references public.retreat_codes (code),
  add column if not exists percent_off integer not null default 0;

-- total_eur holds the discounted total, which can have cents.
alter table public.retreat_reservations alter column total_eur type numeric(10, 2);

-- One live reservation per person and retreat. A cancelled one no longer blocks booking again.
alter table public.retreat_reservations drop constraint if exists retreat_reservations_retreat_slug_email_key;
create unique index if not exists retreat_reservations_live_email_idx
  on public.retreat_reservations (retreat_slug, email) where status <> 'cancelled';
