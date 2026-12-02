-- ════════════════════════════════════════════════════════════════
-- Esquema completo do banco do InvestMap (schema public), como estava
-- no projeto Supabase em 2026-12-02, depois da migração
-- 20261202180223_fix_handle_updated_at_search_path.
--
-- É uma FOTOGRAFIA de referência, não uma migração: não rode no banco
-- de produção. Serve para recriar o banco do zero (ambiente de teste)
-- e para saber o que existe hoje. As tabelas strategies,
-- strategy_categories, assets, transactions e portfolio_snapshots,
-- a tabela finance_subscriptions e as colunas status/updated_at de
-- finance_months foram criadas fora do histórico de migrações; só
-- existem aqui.
--
-- Mudanças novas no banco vão em supabase/migrations/ e, depois de
-- aplicadas, este arquivo é atualizado.
-- ════════════════════════════════════════════════════════════════

-- ── Funções ──

create or replace function public.handle_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$ begin new.updated_at = now(); return new; end; $$;

-- ── Carteira: estratégias, categorias, ativos, movimentações ──

create table public.strategies (
  id text not null primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text,
  deviation_tolerance numeric default 3,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table public.strategies enable row level security;
create policy "Users can manage their own strategies" on public.strategies
  for all using (auth.uid() = user_id);
create trigger on_strategies_updated before update on public.strategies
  for each row execute function public.handle_updated_at();

create table public.strategy_categories (
  id text not null primary key,
  strategy_id text not null references public.strategies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  class_name text not null,
  subclass_name text not null,
  target_percent numeric not null,
  sort_order integer default 0
);
alter table public.strategy_categories enable row level security;
create policy "Users can manage their own categories" on public.strategy_categories
  for all using (auth.uid() = user_id);

create table public.assets (
  id text not null primary key,
  strategy_id text not null references public.strategies(id) on delete cascade,
  category_id text not null references public.strategy_categories(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  ticker text not null,
  info text,
  invested_value numeric default 0,
  current_value numeric default 0,
  updated_at timestamptz default now(),
  created_at timestamptz default now() not null,
  quantity numeric,
  custom_price numeric,
  avg_price numeric,
  price_mode text default 'auto' check (price_mode in ('auto', 'manual')),
  is_archived boolean default false not null
);
create index idx_assets_is_archived on public.assets (is_archived) where is_archived = false;
alter table public.assets enable row level security;
create policy "Users can manage their own assets" on public.assets
  for all using (auth.uid() = user_id);
create trigger on_assets_updated before update on public.assets
  for each row execute function public.handle_updated_at();

create table public.transactions (
  id text not null primary key,
  asset_id text not null references public.assets(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (type in ('buy', 'sell')),
  value numeric not null,
  quantity numeric,
  price numeric,
  notes text,
  date timestamptz default now(),
  date_day date generated always as ((date at time zone 'UTC')::date) stored
);
create unique index unique_transaction_per_asset_day
  on public.transactions (asset_id, date_day, value, type)
  where notes not like 'Ajuste%';
alter table public.transactions enable row level security;
create policy "Users can manage their own transactions" on public.transactions
  for all using (auth.uid() = user_id);

create table public.portfolio_snapshots (
  id text not null primary key,
  strategy_id text not null references public.strategies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  date text not null,
  total_value numeric not null,
  total_invested numeric not null,
  profit_loss numeric not null,
  created_at timestamptz default now(),
  unique (strategy_id, date)
);
alter table public.portfolio_snapshots enable row level security;
create policy "Users can manage their own snapshots" on public.portfolio_snapshots
  for all using (auth.uid() = user_id);

create table public.financial_goals (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  strategy_id text not null,
  title text not null,
  emoji text not null default '🎯',
  target_value numeric not null,
  monthly_contribution numeric,
  monthly_return_rate numeric,
  is_achieved boolean not null default false,
  achieved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index financial_goals_user_id_idx on public.financial_goals (user_id);
create index financial_goals_strategy_id_idx on public.financial_goals (strategy_id);
alter table public.financial_goals enable row level security;
create policy "Users manage own financial goals" on public.financial_goals
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── Imposto de renda ──

create table public.sell_tax_records (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  asset_id text not null,
  asset_ticker text not null,
  sell_value numeric not null,
  cost_basis numeric not null,
  profit_loss numeric not null,
  asset_type text not null default 'acao',
  tax_rate numeric not null default 0,
  tax_due numeric not null default 0,
  is_exempt boolean not null default false,
  exempt_reason text,
  is_loss boolean not null default false,
  loss_used_for_compensation numeric not null default 0,
  tax_paid boolean not null default false,
  tax_paid_at timestamptz,
  darf_period text,
  notes text,
  sell_date date not null default current_date,
  created_at timestamptz not null default now(),
  constraint unique_sell_tax_record unique (user_id, asset_ticker, sell_date)
);
alter table public.sell_tax_records enable row level security;
create policy "sell_tax_records: own select" on public.sell_tax_records for select using (auth.uid() = user_id);
create policy "sell_tax_records: own insert" on public.sell_tax_records for insert with check (auth.uid() = user_id);
create policy "sell_tax_records: own update" on public.sell_tax_records for update using (auth.uid() = user_id);
create policy "sell_tax_records: own delete" on public.sell_tax_records for delete using (auth.uid() = user_id);

create table public.tax_darf_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  darf_code text not null check (darf_code in ('6015', '4600')),
  amount numeric not null check (amount >= 0),
  paid_at date not null,
  created_at timestamptz not null default now()
);
create index tax_darf_payments_user_period_idx on public.tax_darf_payments (user_id, period);
alter table public.tax_darf_payments enable row level security;
create policy "Users manage their own DARF payments" on public.tax_darf_payments
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ── Finanças: meses, lançamentos, categorias, assinaturas ──

create table public.finance_months (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  month text not null,
  created_at timestamptz not null default now(),
  status text not null default 'open',
  updated_at timestamptz not null default now()
);
alter table public.finance_months enable row level security;
create policy "Users can view their own finance months" on public.finance_months for select using (auth.uid() = user_id);
create policy "Users can insert their own finance months" on public.finance_months for insert with check (auth.uid() = user_id);
create policy "Users can update their own finance months" on public.finance_months for update using (auth.uid() = user_id);
create policy "Users can delete their own finance months" on public.finance_months for delete using (auth.uid() = user_id);

create table public.finance_transactions (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  month_id uuid not null references public.finance_months(id) on delete cascade,
  type text not null,
  section text not null,
  description text not null,
  value numeric not null,
  date date not null,
  category text,
  due_day integer,
  cpf_cnpj text,
  payment_status text,
  card text,
  created_at timestamptz not null default now(),
  notes text
);
alter table public.finance_transactions enable row level security;
create policy "Users can view their own finance transactions" on public.finance_transactions for select using (auth.uid() = user_id);
create policy "Users can insert their own finance transactions" on public.finance_transactions for insert with check (auth.uid() = user_id);
create policy "Users can update their own finance transactions" on public.finance_transactions for update using (auth.uid() = user_id);
create policy "Users can delete their own finance transactions" on public.finance_transactions for delete using (auth.uid() = user_id);

create table public.finance_categories (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  constraint finance_categories_user_id_name_key unique (user_id, name)
);
alter table public.finance_categories enable row level security;
create policy "Users can view their own finance categories" on public.finance_categories for select using (auth.uid() = user_id);
create policy "Users can insert their own finance categories" on public.finance_categories for insert with check (auth.uid() = user_id);
create policy "Users can update their own finance categories" on public.finance_categories for update using (auth.uid() = user_id);
create policy "Users can delete their own finance categories" on public.finance_categories for delete using (auth.uid() = user_id);

create or replace function public.seed_finance_categories(p_names text[])
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.finance_categories (user_id, name)
  select auth.uid(), n
  from unnest(p_names) as n
  where auth.uid() is not null
    and not exists (
      select 1 from public.finance_categories c where c.user_id = auth.uid()
    )
  on conflict (user_id, name) do nothing;
$$;
revoke execute on function public.seed_finance_categories(text[]) from public, anon;
grant execute on function public.seed_finance_categories(text[]) to authenticated;

create table public.finance_subscriptions (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  description text not null,
  category text,
  value numeric not null,
  created_at timestamptz not null default now()
);
alter table public.finance_subscriptions enable row level security;
create policy "Users manage their own subscriptions" on public.finance_subscriptions
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
