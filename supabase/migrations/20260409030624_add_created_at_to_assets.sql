ALTER TABLE public.assets
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Para ativos existentes, usa updated_at como aproximação da criação
UPDATE public.assets SET created_at = updated_at WHERE created_at = NOW();
