-- 1. Adicionar colunas quantity e custom_price à tabela assets
ALTER TABLE public.assets
  ADD COLUMN IF NOT EXISTS quantity numeric,
  ADD COLUMN IF NOT EXISTS custom_price numeric;

-- 2. Corrigir asset_type 'stocks' para 'acao' nos registros de IR
UPDATE public.sell_tax_records
SET asset_type = 'acao'
WHERE asset_type = 'stocks';

-- 3. Adicionar constraint de unicidade para evitar duplicatas de IR
ALTER TABLE public.sell_tax_records
  DROP CONSTRAINT IF EXISTS unique_sell_tax_record;

ALTER TABLE public.sell_tax_records
  ADD CONSTRAINT unique_sell_tax_record UNIQUE (user_id, asset_ticker, sell_date);
