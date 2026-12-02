ALTER TABLE public.assets
  ADD COLUMN IF NOT EXISTS price_mode text DEFAULT 'auto'
  CHECK (price_mode IN ('auto', 'manual'));
