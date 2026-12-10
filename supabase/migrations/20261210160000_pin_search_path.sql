-- Pin search_path on the six public functions that had none (Supabase advisor "function_search_path_mutable").
-- None of them reference another schema, so `public` (plus pg_catalog, always searched first) is all they need.
ALTER FUNCTION public.check_one_active_per_type() SET search_path = public;
ALTER FUNCTION public.cleanup_joins_on_plan_deactivate() SET search_path = public;
ALTER FUNCTION public.get_user_activity_limit(uuid) SET search_path = public;
ALTER FUNCTION public.handle_marketing_join() SET search_path = public;
ALTER FUNCTION public.set_event_chat_expires_at() SET search_path = public;
ALTER FUNCTION public.sync_event_chat_member_count() SET search_path = public;
