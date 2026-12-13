-- SHAKE membership ($0.99/month). Everyone is free until free_until_min (13 March 2027); anyone who signs up
-- close to or after that date still gets free_days. The app only asks where it can actually sell the subscription.
CREATE TABLE IF NOT EXISTS public.membership_settings (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled        boolean NOT NULL DEFAULT true,   -- kill switch: false stops the app asking
  free_until_min timestamptz NOT NULL,
  free_days      integer NOT NULL DEFAULT 30
);
ALTER TABLE public.membership_settings ENABLE ROW LEVEL SECURITY; -- no policies: read through get_my_membership()
INSERT INTO public.membership_settings (free_until_min) VALUES ('2027-03-13T00:00:00Z') ON CONFLICT (id) DO NOTHING;

-- Who is paying. Written only by the RevenueCat webhook (service role).
CREATE TABLE IF NOT EXISTS public.memberships (
  user_id     uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  active      boolean NOT NULL DEFAULT false,
  expires_at  timestamptz,
  product_id  text,
  period_type text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read their own membership" ON public.memberships;
CREATE POLICY "Users read their own membership" ON public.memberships FOR SELECT TO authenticated USING (user_id = auth.uid());
REVOKE INSERT, UPDATE, DELETE ON public.memberships FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_my_membership()
RETURNS TABLE (free_until timestamptz, member boolean, due boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT f.free_until, p.paying, (s.enabled AND now() >= f.free_until AND NOT p.paying)
  FROM auth.users u
  CROSS JOIN public.membership_settings s
  CROSS JOIN LATERAL (SELECT greatest(u.created_at + make_interval(days => s.free_days), s.free_until_min) AS free_until) f
  LEFT JOIN public.memberships m ON m.user_id = u.id
  -- one day of grace so a late renewal message does not interrupt a paying member
  CROSS JOIN LATERAL (SELECT COALESCE(m.active AND (m.expires_at IS NULL OR m.expires_at > now() - interval '1 day'), false) AS paying) p
  WHERE u.id = auth.uid()
$$;
REVOKE EXECUTE ON FUNCTION public.get_my_membership() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_membership() TO authenticated;
