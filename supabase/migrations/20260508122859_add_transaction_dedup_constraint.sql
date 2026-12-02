-- Adiciona coluna date_day para deduplicação eficiente
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS date_day date GENERATED ALWAYS AS ((date AT TIME ZONE 'UTC')::date) STORED;

-- Índice único funcional para bloquear duplicatas de importação
CREATE UNIQUE INDEX IF NOT EXISTS unique_transaction_per_asset_day
  ON public.transactions (asset_id, date_day, value, type)
  WHERE notes NOT LIKE 'Ajuste%';

COMMENT ON INDEX unique_transaction_per_asset_day IS
  'Impede transações duplicadas importadas (mesmo ativo, mesmo dia, mesmo valor, mesmo tipo).';
