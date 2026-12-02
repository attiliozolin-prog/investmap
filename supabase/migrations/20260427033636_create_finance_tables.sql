CREATE TABLE public.finance_months (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  month text not null,
  created_at timestamptz default now() not null
);

ALTER TABLE public.finance_months ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own finance months"
  ON public.finance_months FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert their own finance months"
  ON public.finance_months FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own finance months"
  ON public.finance_months FOR UPDATE
  USING (auth.uid() = user_id);

CREATE POLICY "Users can delete their own finance months"
  ON public.finance_months FOR DELETE
  USING (auth.uid() = user_id);

CREATE TABLE public.finance_transactions (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  month_id uuid references public.finance_months on delete cascade not null,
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
  created_at timestamptz default now() not null
);

ALTER TABLE public.finance_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own finance transactions"
  ON public.finance_transactions FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert their own finance transactions"
  ON public.finance_transactions FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own finance transactions"
  ON public.finance_transactions FOR UPDATE
  USING (auth.uid() = user_id);

CREATE POLICY "Users can delete their own finance transactions"
  ON public.finance_transactions FOR DELETE
  USING (auth.uid() = user_id);
