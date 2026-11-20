-- SHAKE Alerts is a paid subscription ($1.99/month, first month free via the App Store introductory offer).
-- RevenueCat's webhook records who is subscribed; send-event-alerts only sends to active subscribers.

CREATE TABLE IF NOT EXISTS public.alert_subscriptions (
  user_id     uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  active      boolean NOT NULL DEFAULT false,
  expires_at  timestamptz,
  product_id  text,
  period_type text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.alert_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read their own alert subscription" ON public.alert_subscriptions;
CREATE POLICY "Users read their own alert subscription" ON public.alert_subscriptions FOR SELECT TO authenticated USING (user_id = auth.uid());
-- written only by the webhook (service role)

-- Where billing exists: iPhone only for now (Android and web have no billing set up yet, so alerts stay free there).
ALTER TABLE public.alert_prefs ADD COLUMN IF NOT EXISTS platform text CHECK (platform IS NULL OR platform IN ('ios', 'android', 'web'));
REVOKE INSERT ON public.alert_prefs FROM authenticated;
GRANT INSERT (user_id, enabled, push, email, city, lat, lng, tz, platform, updated_at) ON public.alert_prefs TO authenticated;
GRANT UPDATE (platform) ON public.alert_prefs TO authenticated;
