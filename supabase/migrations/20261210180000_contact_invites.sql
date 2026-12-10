-- Invites sent to people from a member's phone contacts. Only emails go through us (WhatsApp / SMS open on the member's
-- own phone), and we keep a SHA-256 of the address, never the address itself: enough to stop the same person being
-- mailed twice or spammed by several accounts, without storing anyone's contact details.
CREATE TABLE IF NOT EXISTS public.contact_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inviter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  recipient_hash text NOT NULL,
  channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inviter_id, recipient_hash)
);
CREATE INDEX IF NOT EXISTS idx_contact_invites_inviter_created ON public.contact_invites (inviter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contact_invites_recipient ON public.contact_invites (recipient_hash, created_at DESC);

-- Service role only: the edge function is the single reader and writer.
ALTER TABLE public.contact_invites ENABLE ROW LEVEL SECURITY;

-- Is this address already a SHAKE account? (Inviting an existing member would just be noise.)
CREATE OR REPLACE FUNCTION public.email_is_registered(p_email text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, auth
AS $$ SELECT EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = lower(trim(p_email))) $$;

REVOKE ALL ON FUNCTION public.email_is_registered(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_is_registered(text) TO service_role;
