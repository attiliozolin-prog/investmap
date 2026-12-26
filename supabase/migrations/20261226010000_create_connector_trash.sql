-- Lixeira do conector do Claude: cópia do que ele apaga, para dar para desfazer.
create table if not exists public.connector_trash (
  id uuid default gen_random_uuid() primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('lancamento', 'investimento')),
  payload jsonb not null,
  deleted_at timestamptz not null default now()
);
alter table public.connector_trash enable row level security;
create policy "Users can view their own trash" on public.connector_trash for select using (auth.uid() = user_id);
create policy "Users can insert their own trash" on public.connector_trash for insert with check (auth.uid() = user_id);
create policy "Users can delete their own trash" on public.connector_trash for delete using (auth.uid() = user_id);
