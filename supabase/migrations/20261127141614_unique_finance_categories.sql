with repetidas as (
  select id, row_number() over (partition by user_id, name order by created_at, id) as rn
  from public.finance_categories
)
delete from public.finance_categories
where id in (select id from repetidas where rn > 1);

alter table public.finance_categories
  drop constraint if exists finance_categories_user_id_name_key;

alter table public.finance_categories
  add constraint finance_categories_user_id_name_key unique (user_id, name);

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
