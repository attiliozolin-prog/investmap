-- Adiciona coluna is_archived à tabela assets
-- Permite marcar ativos como encerrados sem deletá-los

ALTER TABLE public.assets
ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;

-- Migra dados existentes: ativos com [[ARCHIVED]] no info ficam marcados
UPDATE public.assets
SET is_archived = TRUE
WHERE info LIKE '%[[ARCHIVED]]%';

-- Limpa a tag [[ARCHIVED]] do campo info (não precisa mais)
UPDATE public.assets
SET info = TRIM(REPLACE(info, '[[ARCHIVED]]', ''))
WHERE info LIKE '%[[ARCHIVED]]%';

-- Index para consultas filtradas
CREATE INDEX IF NOT EXISTS idx_assets_is_archived ON public.assets (is_archived) WHERE is_archived = FALSE;
