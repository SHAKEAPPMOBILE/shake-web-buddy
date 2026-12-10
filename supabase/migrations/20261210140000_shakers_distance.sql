-- "Shakers nearby" sorted by distance. SHAKE stores no precise location, so a member's position is the city of the last thing
-- they joined or hosted. The caller sends where they are (their city's centre) plus the city centres the app already knows;
-- the answer is only user_id + approximate km, never the other member's city, so nobody learns where someone else is beyond
-- "about this far".
CREATE OR REPLACE FUNCTION public.shakers_distance(p_lat double precision, p_lng double precision, p_cities jsonb)
RETURNS TABLE (user_id uuid, distance_km integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH seen AS (
    SELECT h.user_id AS uid, h.city, h.joined_at AS at FROM public.activity_join_history h WHERE h.city IS NOT NULL
    UNION ALL
    SELECT a.user_id, a.city, a.created_at FROM public.user_activities a WHERE a.city IS NOT NULL
  ),
  last_city AS (
    SELECT DISTINCT ON (uid) uid, city FROM seen ORDER BY uid, at DESC
  ),
  coords AS (
    SELECT translate(lower(e->>'name'), 'áàâäãéèêëíìîïóòôöõúùûüñç', 'aaaaaeeeeiiiiooooouuuunc') AS key,
           (e->>'lat')::double precision AS lat,
           (e->>'lng')::double precision AS lng
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_cities) = 'array' THEN p_cities ELSE '[]'::jsonb END) e
  )
  SELECT l.uid,
         round(6371 * 2 * asin(least(1, sqrt(
           power(sin(radians(c.lat - p_lat) / 2), 2) +
           cos(radians(p_lat)) * cos(radians(c.lat)) * power(sin(radians(c.lng - p_lng) / 2), 2)
         ))))::integer
  FROM last_city l
  JOIN coords c ON c.key = translate(lower(l.city), 'áàâäãéèêëíìîïóòôöõúùûüñç', 'aaaaaeeeeiiiiooooouuuunc')
  WHERE auth.uid() IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.shakers_distance(double precision, double precision, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shakers_distance(double precision, double precision, jsonb) TO authenticated;
