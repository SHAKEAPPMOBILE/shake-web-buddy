-- A search can be redone once the person changes their interests (at most 3 times a week).
ALTER TABLE public.discover_runs
  ADD COLUMN IF NOT EXISTS interests_key text,
  ADD COLUMN IF NOT EXISTS reruns integer NOT NULL DEFAULT 0;
