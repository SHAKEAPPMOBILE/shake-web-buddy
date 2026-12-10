-- One seat rule for members AND guest tickets, enforced where the row is inserted so two people paying at the same
-- moment can't both take the last seat (the old check only ran when checkout started, long before payment).
--
-- Capacity of a plan: the plan's own number; the standing Dinner/Brunch groups (auto-generated) default to 7; a
-- user-made plan with no number is unlimited (same as check_activity_group_cap always treated it).
CREATE OR REPLACE FUNCTION public.plan_capacity(p_activity uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN capacity IS NULL AND NOT COALESCE(is_auto_generated, false) THEN NULL
    ELSE COALESCE(capacity, 7)
  END
  FROM public.user_activities WHERE id = p_activity;
$$;

-- Seats in use: members who joined + guests holding a ticket who have not signed up since (a claimed guest is already a
-- member). p_ignore_email leaves out that person's own unclaimed ticket, so claiming it on signup doesn't count twice.
CREATE OR REPLACE FUNCTION public.plan_seats_taken(p_activity uuid, p_ignore_email text DEFAULT NULL)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    (SELECT count(*) FROM public.activity_joins j
       WHERE j.activity_id = p_activity AND (j.expires_at IS NULL OR j.expires_at > now()))::integer
    +
    (SELECT count(*) FROM public.guest_joins g
       WHERE g.activity_id = p_activity AND g.claimed_by IS NULL
         AND (p_ignore_email IS NULL OR lower(g.email) <> lower(p_ignore_email)))::integer;
$$;

REVOKE ALL ON FUNCTION public.plan_capacity(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.plan_seats_taken(uuid, text) FROM PUBLIC, anon, authenticated;

-- Members: now also counts guest tickets, and serialises concurrent joins of the same plan.
CREATE OR REPLACE FUNCTION public.check_activity_group_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cap integer;
  member_email text;
BEGIN
  cap := public.plan_capacity(NEW.activity_id);
  IF cap IS NULL THEN RETURN NEW; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.activity_id::text, 0));
  SELECT lower(email) INTO member_email FROM auth.users WHERE id = NEW.user_id;

  IF public.plan_seats_taken(NEW.activity_id, member_email) >= cap THEN
    RAISE EXCEPTION 'Activity is full (max % participants)', cap;
  END IF;
  RETURN NEW;
END;
$$;

-- Guests: the same rule when the ticket is created (after payment). The edge function refunds when this says plan_full.
CREATE OR REPLACE FUNCTION public.guest_joins_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cap integer;
BEGIN
  IF NEW.activity_id IS NULL THEN RETURN NEW; END IF;
  cap := public.plan_capacity(NEW.activity_id);
  IF cap IS NULL THEN RETURN NEW; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.activity_id::text, 0));
  IF public.plan_seats_taken(NEW.activity_id, NULL) >= cap THEN
    RAISE EXCEPTION 'plan_full (max % participants)', cap;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guest_joins_cap ON public.guest_joins;
CREATE TRIGGER trg_guest_joins_cap
  BEFORE INSERT ON public.guest_joins
  FOR EACH ROW EXECUTE FUNCTION public.guest_joins_cap();

REVOKE ALL ON FUNCTION public.guest_joins_cap() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_activity_group_cap() FROM PUBLIC, anon, authenticated;
