-- Card payments for /retreats through Stripe Checkout. A booking is "pending" while the
-- guest is on Stripe's page (its place is held), then "reserved" once Stripe says it is paid.
alter table public.retreat_reservations
  add column if not exists stripe_session_id text unique,
  add column if not exists amount_paid_cents integer,
  add column if not exists paid_at timestamptz;

alter table public.retreat_reservations drop constraint if exists retreat_reservations_status_check;
alter table public.retreat_reservations add constraint retreat_reservations_status_check
  check (status in ('pending', 'reserved', 'waitlist', 'cancelled'));

-- Confirms payments from guests who closed the tab before coming back from Stripe.
-- The call carries no secret: it only asks the function to check pending bookings with Stripe.
select cron.schedule(
  'settle-retreat-payments',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://mpgrjzubegorcijgfjri.supabase.co/functions/v1/reserve-retreat',
    body := '{"action":"settle-pending"}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (select 1 from public.retreat_reservations where status = 'pending');
  $$
);
