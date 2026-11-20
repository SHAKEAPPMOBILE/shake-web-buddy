-- The app saves alert settings with an upsert, which also rewrites user_id on conflict;
-- without UPDATE on that column every save failed with "permission denied". RLS (user_id = auth.uid()) still pins it to the person.
GRANT UPDATE (user_id) ON public.alert_prefs TO authenticated;
