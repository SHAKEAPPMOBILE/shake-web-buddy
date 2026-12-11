-- Every block now records the path it came from, so the admin Blocked tab can always say how it happened
-- (the reason itself lives in user_reports when the blocker filed one).
-- The default keeps app builds that predate this column working: their blocks are labelled 'legacy_app'
-- instead of failing, and the admin tab says "older app version, path not recorded".
ALTER TABLE public.user_blocks
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy_app';

ALTER TABLE public.user_blocks
  DROP CONSTRAINT IF EXISTS user_blocks_source_check;
ALTER TABLE public.user_blocks
  ADD CONSTRAINT user_blocks_source_check
  CHECK (source IN ('profile', 'report', 'chat', 'friends', 'legacy_app'));

COMMENT ON COLUMN public.user_blocks.source IS
  'Path the block came from: profile (Block button on a profile), report (blocked while reporting), chat (private chat menu), friends (friends list), legacy_app (app build that did not send a path).';
