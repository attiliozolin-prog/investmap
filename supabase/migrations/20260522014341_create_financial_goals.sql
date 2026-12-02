-- Tabela de metas financeiras do usuário
create table if not exists public.financial_goals (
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

-- Índices
create index if not exists financial_goals_user_id_idx on public.financial_goals(user_id);
create index if not exists financial_goals_strategy_id_idx on public.financial_goals(strategy_id);

-- RLS
alter table public.financial_goals enable row level security;

-- Política: usuário gerencia apenas suas próprias metas
create policy "Users manage own financial goals"
  on public.financial_goals
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
