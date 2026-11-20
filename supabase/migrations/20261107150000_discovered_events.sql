-- "Find on the internet": per-user list of public events found on the web that match the
-- user's signup interests. The list lives for one week (expires_at) and only holds events
-- that start inside that week. Rows are written by the discover-events edge function
-- (service role); users can only read their own, still-live rows.

CREATE TABLE IF NOT EXISTS public.discover_runs (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  city       text NOT NULL,
  ran_at     timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  found      integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.discovered_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description text CHECK (description IS NULL OR char_length(description) <= 600),
  venue       text CHECK (venue IS NULL OR char_length(venue) <= 200),
  address     text CHECK (address IS NULL OR char_length(address) <= 300),
  city        text NOT NULL,
  category    text,
  starts_at   timestamptz NOT NULL,
  url         text NOT NULL CHECK (url ~* '^https://'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS discovered_events_user_idx
  ON public.discovered_events (user_id, expires_at, starts_at);

ALTER TABLE public.discover_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovered_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read their own discover run" ON public.discover_runs;
CREATE POLICY "Users read their own discover run" ON public.discover_runs
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users read their own live discovered events" ON public.discovered_events;
CREATE POLICY "Users read their own live discovered events" ON public.discovered_events
  FOR SELECT TO authenticated USING (user_id = auth.uid() AND expires_at > now());

-- Clean up expired rows daily (the app already ignores them; this just keeps the table small).
SELECT cron.unschedule('purge-discovered-events') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-discovered-events');
SELECT cron.schedule(
  'purge-discovered-events',
  '17 4 * * *',
  $$ DELETE FROM public.discovered_events WHERE expires_at < now() - interval '1 day'; $$
);
