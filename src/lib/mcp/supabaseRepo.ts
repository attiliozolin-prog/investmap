/**
 * Banco visto pelo conector: sempre com o token de quem entrou, então o RLS
 * do Supabase vale como no app. Nada aqui usa a service role.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/fetchAllRows';
import type { FinanceRepo, MonthRow, TxRow } from './tools';

export function supabaseRepo(db: SupabaseClient, userId: string): FinanceRepo {
  const txs = () => db.from('finance_transactions').select('*').eq('user_id', userId);

  return {
    async months() {
      const { data, error } = await db.from('finance_months').select('id, month, status').eq('user_id', userId);
      if (error) throw error;
      return (data ?? []) as MonthRow[];
    },
    async categories() {
      const { data, error } = await db.from('finance_categories').select('name').eq('user_id', userId);
      if (error) throw error;
      return (data ?? []).map(c => c.name as string);
    },
    async monthTransactions(monthId) {
      const { data, error } = await fetchAllRows((from, to) =>
        txs().eq('month_id', monthId).order('created_at').order('id').range(from, to));
      if (error) throw error;
      return (data ?? []) as TxRow[];
    },
    async openBills() {
      const { data, error } = await fetchAllRows((from, to) =>
        txs().eq('section', 'boleto').in('payment_status', ['pending', 'scheduled', 'previsto', 'overdue'])
          .order('created_at').order('id').range(from, to));
      if (error) throw error;
      return (data ?? []) as TxRow[];
    },
    async transaction(id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const { data, error } = await txs().eq('id', id).maybeSingle();
      if (error) throw error;
      return data as TxRow | null;
    },
    async insert(row) {
      const { data, error } = await db.from('finance_transactions')
        .insert({ id: crypto.randomUUID(), user_id: userId, ...row })
        .select('*').single();
      if (error) throw error;
      return data as TxRow;
    },
    async settle(id, fromStatus, patch) {
      const { data, error } = await db.from('finance_transactions')
        .update(patch).eq('id', id).eq('user_id', userId).eq('payment_status', fromStatus)
        .select('*').maybeSingle();
      if (error) throw error;
      return data as TxRow | null;
    },
  };
}
