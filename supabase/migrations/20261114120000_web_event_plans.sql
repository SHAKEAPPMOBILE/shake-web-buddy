-- Events found on the web (Luma, Meetup, Eventbrite, Ticketmaster, Bol) can be joined inside SHAKE.
-- The first person to join creates one shared plan owned by the "SHAKE Events" account; everyone who joins after
-- lands in the same plan (and its chat). The organizer's own link stays on the plan as the ticket link.

alter table public.user_activities
  add column if not exists is_web_event boolean not null default false;

create unique index if not exists user_activities_web_event_uid
  on public.user_activities (external_uid) where is_web_event;
