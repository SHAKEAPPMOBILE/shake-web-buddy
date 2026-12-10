-- Security review 2026-12-10: SECURITY DEFINER functions were callable by logged-out visitors (anon) through /rest/v1/rpc.
--  * get_user_age / get_user_points are used on other members' profiles, so signed-in users keep them; anon loses them.
--  * claim_welcome_bonus changed another user's row for any uuid: now only the user themself (or the service role) can claim.
--  * trigger functions never need to be callable by API roles.

create or replace function public.claim_welcome_bonus(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  claimed_now boolean;
begin
  -- A signed-in caller can only claim for themself (the service role has no auth.uid()).
  if auth.uid() is not null and auth.uid() <> target_user_id then
    return false;
  end if;
  if not public.is_profile_complete(target_user_id) then
    return false;
  end if;
  update public.profiles_private
  set welcome_bonus_claimed = true
  where user_id = target_user_id and welcome_bonus_claimed = false
  returning true into claimed_now;
  return coalesce(claimed_now, false);
end;
$$;

revoke execute on function public.claim_welcome_bonus(uuid) from public, anon;
revoke execute on function public.get_user_age(uuid) from public, anon;
revoke execute on function public.get_user_points(uuid) from public, anon;
revoke execute on function public.is_profile_complete(uuid) from public, anon;
revoke execute on function public.users_matched(uuid, uuid) from public, anon;
revoke execute on function public.generate_referral_code(text) from public, anon;
revoke execute on function public.get_my_active_plans(uuid) from public, anon;

do $$
declare f text;
begin
  foreach f in array array[
    'enforce_plan_audience','handle_auth_user_null_tokens','handle_friend_request_insert','handle_marketing_join',
    'handle_new_user','handle_referral_code','handle_user_updated','log_activity_join_history',
    'notify_plan_join_milestone','track_guest_attendance','track_plan_attendance'
  ] loop
    execute format('revoke execute on function public.%I() from public, anon, authenticated', f);
  end loop;
end $$;

-- ONE: an inviter must not be able to list who they pinged (only the invitee reads their own invite).
drop policy if exists "invitee reads own nearby invites" on public.nearby_invites;
create policy "invitee reads own nearby invites" on public.nearby_invites
  for select to authenticated using (invitee_id = auth.uid());
