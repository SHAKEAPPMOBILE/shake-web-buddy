ALTER TABLE public.discovered_events
  ADD COLUMN IF NOT EXISTS image_url text CHECK (image_url IS NULL OR (image_url ~* '^https://' AND char_length(image_url) <= 600));
