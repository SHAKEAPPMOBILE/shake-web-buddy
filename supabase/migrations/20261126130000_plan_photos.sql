-- More than one picture per plan. `promo_image_url` stays the cover (everything that already reads it keeps
-- working); `promo_image_urls` holds the extra pictures, in order, so a plan's gallery is [cover, ...extras].
alter table public.user_activities
  add column if not exists promo_image_urls text[] not null default '{}';

-- A recurring plan's next date keeps all of its pictures.
create or replace function public.roll_recurring_plans()
returns integer language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_tz text;
  v_step interval;
  v_next timestamptz;
  v_n integer;
  v_count integer := 0;
begin
  for r in
    select * from user_activities
    where is_active = true and recurrence is not null and recurrence_rolled = false
      and scheduled_for < now() - interval '1 hour'
    order by scheduled_for
    limit 200
  loop
    v_tz := coalesce(nullif(r.recurrence_tz, ''), 'UTC');
    begin
      perform now() at time zone v_tz;
    exception when others then
      v_tz := 'UTC';
    end;
    v_step := case r.recurrence when 'weekly' then interval '7 days' when 'biweekly' then interval '14 days' else interval '1 month' end;

    -- First occurrence that is still in the future (counted from the original date, so a monthly plan on
    -- the 31st doesn't drift to the 30th for good).
    v_n := 1;
    loop
      v_next := ((r.scheduled_for at time zone v_tz) + v_step * v_n) at time zone v_tz;
      exit when v_next > now();
      v_n := v_n + 1;
    end loop;

    insert into user_activities (
      user_id, activity_type, city, scheduled_for, note, title, price_amount, price_tiers, capacity, audience,
      venue_name, venue_address, venue_lat, venue_lng, promo_video_url, promo_image_url, promo_image_urls, promo_video_thumbnail_url,
      description, background_id, requires_ticket, recurrence, recurrence_tz, is_active, is_auto_generated, is_quick_post
    ) values (
      r.user_id, r.activity_type, r.city, v_next, r.note, r.title, r.price_amount, r.price_tiers, r.capacity, r.audience,
      r.venue_name, r.venue_address, r.venue_lat, r.venue_lng, r.promo_video_url, r.promo_image_url, r.promo_image_urls, r.promo_video_thumbnail_url,
      r.description, r.background_id, r.requires_ticket, r.recurrence, v_tz, true, false, false
    );

    -- Same row createActivity() adds for the host, expiring at the end of the new plan's day.
    insert into activity_joins (user_id, activity_type, city, expires_at)
    values (
      r.user_id, r.activity_type, r.city,
      (date_trunc('day', v_next at time zone v_tz) + interval '1 day' - interval '1 second') at time zone v_tz
    );

    update user_activities set recurrence_rolled = true where id = r.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
