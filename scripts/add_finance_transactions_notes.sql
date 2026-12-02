-- Observações dos lançamentos do Finanças (ex.: aviso de valor estimado em conta Prevista).
-- Aplicada no projeto Supabase em 2026-12-02. Aditiva: coluna nova, vazia, nenhum dado alterado.
alter table public.finance_transactions add column if not exists notes text;
