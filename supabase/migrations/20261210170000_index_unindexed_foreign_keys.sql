-- Index the 16 foreign keys the performance advisor flagged (activity_joins.activity_id is hit by every seat count).
CREATE INDEX IF NOT EXISTS idx_activity_joins_activity_id ON public.activity_joins (activity_id);
CREATE INDEX IF NOT EXISTS idx_activity_message_reactions_user_id ON public.activity_message_reactions (user_id);
CREATE INDEX IF NOT EXISTS idx_activity_messages_user_id ON public.activity_messages (user_id);
CREATE INDEX IF NOT EXISTS idx_event_chat_members_event_id ON public.event_chat_members (event_id);
CREATE INDEX IF NOT EXISTS idx_event_chat_messages_user_id ON public.event_chat_messages (user_id);
CREATE INDEX IF NOT EXISTS idx_event_chat_reactions_user_id ON public.event_chat_reactions (user_id);
CREATE INDEX IF NOT EXISTS idx_guest_joins_claimed_by ON public.guest_joins (claimed_by);
CREATE INDEX IF NOT EXISTS idx_match_me_up_shown_shown_user_id ON public.match_me_up_shown (shown_user_id);
CREATE INDEX IF NOT EXISTS idx_plan_cohosts_invited_by ON public.plan_cohosts (invited_by);
CREATE INDEX IF NOT EXISTS idx_plan_cohosts_user_id ON public.plan_cohosts (user_id);
CREATE INDEX IF NOT EXISTS idx_plan_email_invites_invited_by ON public.plan_email_invites (invited_by);
CREATE INDEX IF NOT EXISTS idx_plan_message_reactions_user_id ON public.plan_message_reactions (user_id);
CREATE INDEX IF NOT EXISTS idx_plan_messages_activity_id ON public.plan_messages (activity_id);
CREATE INDEX IF NOT EXISTS idx_private_message_reactions_user_id ON public.private_message_reactions (user_id);
CREATE INDEX IF NOT EXISTS idx_referral_clicks_referred_user_id ON public.referral_clicks (referred_user_id);
CREATE INDEX IF NOT EXISTS idx_reported_content_reporter_id ON public.reported_content (reporter_id);
