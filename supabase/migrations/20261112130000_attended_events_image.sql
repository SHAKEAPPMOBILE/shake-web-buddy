-- The attended-events list shows each event's own picture when it has one.
drop function if exists public.my_attended_events();
create function public.my_attended_events()
returns table (
  activity_id uuid, activity_type text, note text, city text, scheduled_for timestamptz,
  host_id uuid, host_name text, host_avatar text, attendees integer, promo_image_url text
)
language sql security definer set search_path = public as $$
  select ua.id, ua.activity_type, ua.note, ua.city, ua.scheduled_for,
         ua.user_id, hp.name, hp.avatar_url, coalesce(pat.attendees, 0), ua.promo_image_url
  from plan_attendees pa
  join user_activities ua on ua.id = pa.activity_id
  left join profiles hp on hp.user_id = ua.user_id
  left join plan_attendance pat on pat.activity_id = ua.id
  where pa.user_id = auth.uid()
  order by ua.scheduled_for desc
$$;
revoke execute on function public.my_attended_events() from public, anon;
grant execute on function public.my_attended_events() to authenticated;
