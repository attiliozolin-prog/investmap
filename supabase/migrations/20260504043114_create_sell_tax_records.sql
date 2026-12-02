CREATE TABLE public.sell_tax_records (
  id          uuid    default gen_random_uuid() primary key,
  user_id     uuid    references auth.users on delete cascade not null,
  asset_id    text    not null,
  asset_ticker text   not null,
  sell_value  numeric not null,
  cost_basis  numeric not null,
  profit_loss numeric not null,
  asset_type  text    not null default 'acao',   -- acao | etf | fii | lci_lca | renda_fixa
  tax_rate    numeric not null default 0,
  tax_due     numeric not null default 0,
  is_exempt   boolean not null default false,
  exempt_reason text,
  is_loss     boolean not null default false,
  loss_used_for_compensation numeric not null default 0,
  tax_paid    boolean not null default false,
  tax_paid_at timestamptz,
  darf_period text,                              -- formato YYYY-MM
  notes       text,
  sell_date   date    not null default current_date,
  created_at  timestamptz default now() not null
);

ALTER TABLE public.sell_tax_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sell_tax_records: own select"  ON public.sell_tax_records FOR SELECT  USING (auth.uid() = user_id);
CREATE POLICY "sell_tax_records: own insert"  ON public.sell_tax_records FOR INSERT  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "sell_tax_records: own update"  ON public.sell_tax_records FOR UPDATE  USING (auth.uid() = user_id);
CREATE POLICY "sell_tax_records: own delete"  ON public.sell_tax_records FOR DELETE  USING (auth.uid() = user_id);
