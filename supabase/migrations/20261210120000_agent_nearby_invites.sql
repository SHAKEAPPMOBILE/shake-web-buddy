-- ONE (the in-app agent): nearby invites, daily usage cap, and an opt-out.

-- "Ask people nearby to join": one row per invited person. Rows are written only by the agent-invite-nearby edge function.
create table if not exists public.nearby_invites (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null,
  invitee_id uuid not null,
  activity_type text not null,
  city text not null,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  dismissed_at timestamptz,
  joined_at timestamptz,
  unique (inviter_id, invitee_id, activity_type, city)
);
create index if not exists nearby_invites_invitee_idx on public.nearby_invites (invitee_id, created_at desc);
create index if not exists nearby_invites_inviter_idx on public.nearby_invites (inviter_id, created_at desc);

alter table public.nearby_invites enable row level security;

drop policy if exists "invitee reads own nearby invites" on public.nearby_invites;
create policy "invitee reads own nearby invites" on public.nearby_invites
  for select to authenticated using (invitee_id = auth.uid() or inviter_id = auth.uid());

-- The invitee can mark an invite seen / dismissed / joined, nothing else.
drop policy if exists "invitee updates own nearby invites" on public.nearby_invites;
create policy "invitee updates own nearby invites" on public.nearby_invites
  for update to authenticated using (invitee_id = auth.uid()) with check (invitee_id = auth.uid());

revoke update on public.nearby_invites from authenticated;
grant update (seen_at, dismissed_at, joined_at) on public.nearby_invites to authenticated;

-- Per-user, per-day counter for the agent's LLM calls (cost cap). Service role only.
create table if not exists public.agent_usage (
  user_id uuid not null,
  day date not null default current_date,
  calls integer not null default 0,
  primary key (user_id, day)
);
alter table public.agent_usage enable row level security;

-- Opt-out for invites from people nearby (the invite card has a "stop these" link that flips it).
alter table public.profiles_private add column if not exists nearby_invites_enabled boolean not null default true;
