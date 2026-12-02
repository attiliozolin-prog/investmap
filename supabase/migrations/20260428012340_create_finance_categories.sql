CREATE TABLE public.finance_categories (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  name text not null,
  created_at timestamptz default now() not null
);

ALTER TABLE public.finance_categories ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own finance categories"
  ON public.finance_categories FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert their own finance categories"
  ON public.finance_categories FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own finance categories"
  ON public.finance_categories FOR UPDATE
  USING (auth.uid() = user_id);

CREATE POLICY "Users can delete their own finance categories"
  ON public.finance_categories FOR DELETE
  USING (auth.uid() = user_id);
