-- A Dinner/Brunch seat used to last 5 days from the moment of joining, whatever the event date. Last week's people showed up
-- on next week's card, blocked the next join ("already joined"), and early joiners could expire before their own event.
-- A group seat now lasts until 24 h after its event (the same window get_my_active_plans shows it).
create or replace function public.set_join_expiry() returns trigger
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  if new.activity_id is null then return new; end if;
  select is_auto_generated, scheduled_for into a from user_activities where id = new.activity_id;
  if a.scheduled_for is null then return new; end if;
  if a.is_auto_generated then
    new.expires_at := a.scheduled_for + interval '24 hours';
  elsif new.expires_at is not null then
    new.expires_at := greatest(new.expires_at, a.scheduled_for + interval '24 hours');
  end if;
  return new;
end $$;
revoke all on function public.set_join_expiry() from public, anon, authenticated;

drop trigger if exists set_join_expiry on public.activity_joins;
create trigger set_join_expiry before insert on public.activity_joins
  for each row execute function public.set_join_expiry();

-- A seat at an earlier week's event no longer holds the coming one.
create or replace function public.check_one_active_per_type() returns trigger
language plpgsql set search_path to 'public' as $$
declare target record;
begin
  select is_auto_generated, scheduled_for into target from user_activities where id = new.activity_id;
  if target.is_auto_generated is not true then
    return new;
  end if;

  if exists (
    select 1
    from activity_joins j
    left join user_activities g on g.id = j.activity_id
    where j.user_id = new.user_id
      and j.activity_type = new.activity_type
      and (j.expires_at is null or j.expires_at > now())
      and (g.scheduled_for is null or target.scheduled_for is null or g.scheduled_for::date >= target.scheduled_for::date)
  ) then
    raise exception 'User already has an active join for activity type %', new.activity_type
      using errcode = 'unique_violation';
  end if;

  return new;
end $$;

-- Existing group seats get the same rule.
update public.activity_joins j
set expires_at = g.scheduled_for + interval '24 hours'
from public.user_activities g
where g.id = j.activity_id and g.is_auto_generated and g.scheduled_for is not null
  and j.expires_at is distinct from g.scheduled_for + interval '24 hours';
