-- Guests (people with no SHAKE account) can buy a ticket to a paid plan and get it by email.
-- A paid guest ticket is a guest_joins row that also carries what was charged, the Stripe session
-- it came from, and its own check-in code. Still no public RLS: every read and write goes through
-- service-role edge functions (create-guest-checkout / stripe-webhook / get-guest-join).

alter table public.guest_joins
  add column if not exists amount_paid_cents integer,
  add column if not exists price_tier_label text,
  add column if not exists stripe_session_id text,
  add column if not exists ticket_code text,
  add column if not exists checked_in_at timestamptz,
  add column if not exists checked_in_by uuid;

-- One guest row per Stripe session (so the webhook and the return page can both fulfil, once), and
-- a ticket code that can never collide with another guest's.
create unique index if not exists guest_joins_stripe_session_uidx on public.guest_joins(stripe_session_id) where stripe_session_id is not null;
create unique index if not exists guest_joins_ticket_code_uidx on public.guest_joins(ticket_code) where ticket_code is not null;

-- ── Attendance: a paid guest counts as an attendee of the plan ───────────────
-- When the guest later signs up and claims the ticket, an activity_joins row is created (which the
-- existing trigger counts), so claiming takes the guest's own count back off.
create or replace function public.track_guest_attendance()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.activity_id is not null and new.amount_paid_cents is not null then
      insert into plan_attendance (activity_id, attendees) values (new.activity_id, 1)
      on conflict (activity_id) do update set attendees = plan_attendance.attendees + 1;
    end if;
  elsif tg_op = 'UPDATE' then
    if new.activity_id is not null and new.amount_paid_cents is not null and old.claimed_by is null and new.claimed_by is not null then
      update plan_attendance set attendees = greatest(attendees - 1, 0) where activity_id = new.activity_id;
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_track_guest_attendance on public.guest_joins;
create trigger trg_track_guest_attendance
after insert or update on public.guest_joins
for each row execute function public.track_guest_attendance();

-- ── Scanning: a host scans a guest's emailed QR exactly like a member's ──────
create or replace function public.scan_ticket(p_activity_id uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_ticket plan_tickets%rowtype;
  v_guest guest_joins%rowtype;
  v_name text;
  v_avatar text;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  if not (
    exists (select 1 from user_activities where id = p_activity_id and user_id = v_uid)
    or exists (select 1 from plan_cohosts where activity_id = p_activity_id and user_id = v_uid and status = 'active')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_host');
  end if;

  select * into v_ticket from plan_tickets where code = trim(p_code);
  if found then
    if v_ticket.activity_id <> p_activity_id then return jsonb_build_object('ok', false, 'reason', 'wrong_event'); end if;

    select name, avatar_url into v_name, v_avatar from profiles where user_id = v_ticket.user_id;

    -- The "is null" in the where clause makes a double scan lose the race instead of passing twice.
    update plan_tickets set checked_in_at = now(), checked_in_by = v_uid
     where id = v_ticket.id and checked_in_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'already_checked_in', 'name', v_name, 'avatar_url', v_avatar,
                                'checked_in_at', v_ticket.checked_in_at);
    end if;
    return jsonb_build_object('ok', true, 'name', v_name, 'avatar_url', v_avatar);
  end if;

  -- Not a member's ticket: a guest's (bought without an account).
  select * into v_guest from guest_joins where ticket_code = trim(p_code);
  if not found then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  if v_guest.activity_id is distinct from p_activity_id then return jsonb_build_object('ok', false, 'reason', 'wrong_event'); end if;

  v_name := coalesce(nullif(trim(v_guest.name), ''), 'Guest');
  update guest_joins set checked_in_at = now(), checked_in_by = v_uid
   where id = v_guest.id and checked_in_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'already_checked_in', 'name', v_name, 'avatar_url', null,
                              'checked_in_at', v_guest.checked_in_at);
  end if;
  return jsonb_build_object('ok', true, 'name', v_name, 'avatar_url', null);
end;
$$;

revoke execute on function public.scan_ticket(uuid, text) from public, anon;
grant execute on function public.scan_ticket(uuid, text) to authenticated;

-- How many of a plan's guests have been scanned in (hosts and co-hosts only; the table itself has no read policy).
create or replace function public.guest_checkin_count(p_activity_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_n integer;
begin
  if v_uid is null then return 0; end if;
  if not (
    exists (select 1 from user_activities where id = p_activity_id and user_id = v_uid)
    or exists (select 1 from plan_cohosts where activity_id = p_activity_id and user_id = v_uid and status = 'active')
  ) then return 0; end if;
  select count(*) into v_n from guest_joins where activity_id = p_activity_id and checked_in_at is not null and claimed_by is null;
  return v_n;
end;
$$;

revoke execute on function public.guest_checkin_count(uuid) from public, anon;
grant execute on function public.guest_checkin_count(uuid) to authenticated;
