-- Event alerts: people who opt in get a push when something trending that matches their interests is on in their city,
-- and a weekly email of picks. Free for now; trial_ends_at records the free first month so alerts can become a paid
-- feature later without losing anyone's free month.

CREATE TABLE IF NOT EXISTS public.alert_prefs (
  user_id        uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled        boolean NOT NULL DEFAULT false,
  push           boolean NOT NULL DEFAULT true,
  email          boolean NOT NULL DEFAULT true,
  city           text CHECK (city IS NULL OR char_length(city) <= 80),
  lat            double precision CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  lng            double precision CHECK (lng IS NULL OR lng BETWEEN -180 AND 180),
  tz             text CHECK (tz IS NULL OR char_length(tz) <= 64),
  trial_ends_at  timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  last_push_at   timestamptz,
  last_email_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- What each person has already been told about, so nothing is sent twice.
CREATE TABLE IF NOT EXISTS public.alert_sent (
  user_id  uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  url      text NOT NULL,
  kind     text NOT NULL CHECK (kind IN ('push', 'email')),
  sent_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, url, kind)
);

ALTER TABLE public.alert_prefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_sent ENABLE ROW LEVEL SECURITY; -- no policies: only the server reads and writes it

DROP POLICY IF EXISTS "Users read their own alert settings" ON public.alert_prefs;
CREATE POLICY "Users read their own alert settings" ON public.alert_prefs FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users add their own alert settings" ON public.alert_prefs;
CREATE POLICY "Users add their own alert settings" ON public.alert_prefs FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "Users change their own alert settings" ON public.alert_prefs;
CREATE POLICY "Users change their own alert settings" ON public.alert_prefs FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "Users delete their own alert settings" ON public.alert_prefs;
CREATE POLICY "Users delete their own alert settings" ON public.alert_prefs FOR DELETE TO authenticated USING (user_id = auth.uid());

-- People cannot rewrite their own send history or trial through the app: only these columns are theirs to change.
REVOKE UPDATE ON public.alert_prefs FROM authenticated;
GRANT UPDATE (enabled, push, email, city, lat, lng, tz, updated_at) ON public.alert_prefs TO authenticated;
