/**
 * Banco visto pelo conector: sempre com o token de quem entrou, então o RLS
 * do Supabase vale como no app. Nada aqui usa a service role.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/fetchAllRows';
import type {
  AssetRow, FinanceRepo, MonthRow, PortfolioCategoryRow, SellRecordRow, TradeRow, TrashRow, TxRow,
} from './repo';
import { ToolError } from './rules';

export function supabaseRepo(db: SupabaseClient, userId: string): FinanceRepo {
  const txs = () => db.from('finance_transactions').select('*').eq('user_id', userId);
  const mine = (table: string) => db.from(table).select('*').eq('user_id', userId);
  const add = async (table: string, row: object) => {
    const { error } = await db.from(table).insert({ ...row, user_id: userId });
    if (error) throw error;
  };
  const drop = async (table: string, id: string) => {
    const { error } = await db.from(table).delete().eq('id', id).eq('user_id', userId);
    if (error) throw error;
  };
  const all = async <T>(table: string, column?: string, value?: string): Promise<T[]> => {
    const { data, error } = await fetchAllRows((from, to) => {
      const query = column ? mine(table).eq(column, value!) : mine(table);
      return query.order('id').range(from, to);
    });
    if (error) throw error;
    return (data ?? []) as T[];
  };
  const noTrash = () => new ToolError('A lixeira ainda não existe no banco, então não apago nada. Falta aplicar a migração connector_trash.');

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
        .insert({ ...row, id: row.id ?? crypto.randomUUID(), user_id: userId })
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
    async update(id, patch) {
      const { data, error } = await db.from('finance_transactions')
        .update(patch).eq('id', id).eq('user_id', userId).select('*').maybeSingle();
      if (error) throw error;
      return data as TxRow | null;
    },
    remove: id => drop('finance_transactions', id),

    portfolioCategories: () => all<PortfolioCategoryRow>('strategy_categories'),
    assets: () => all<AssetRow>('assets'),
    insertAsset: row => add('assets', row),
    async updateAsset(id, patch) {
      const { error } = await db.from('assets').update(patch).eq('id', id).eq('user_id', userId);
      if (error) throw error;
    },
    removeAsset: id => drop('assets', id),
    assetTrades: assetId => all<TradeRow>('transactions', 'asset_id', assetId),
    async trade(id) {
      const { data, error } = await mine('transactions').eq('id', id).maybeSingle();
      if (error) throw error;
      return data as TradeRow | null;
    },
    insertTrade: row => add('transactions', row),
    removeTrade: id => drop('transactions', id),
    async sellRecords(month) {
      const [y, m] = month.split('-').map(Number);
      const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
      const { data, error } = await mine('sell_tax_records').gte('sell_date', `${month}-01`).lt('sell_date', next);
      if (error) throw error;
      return (data ?? []) as SellRecordRow[];
    },
    insertSellRecord: row => add('sell_tax_records', row),
    removeSellRecord: id => drop('sell_tax_records', id),

    async trashPut(kind, payload) {
      const id = crypto.randomUUID();
      const { error } = await db.from('connector_trash').insert({ id, user_id: userId, kind, payload });
      if (error) throw noTrash();
      return id;
    },
    async trashList() {
      const { data, error } = await mine('connector_trash').order('deleted_at', { ascending: false }).limit(50);
      if (error) throw noTrash();
      return (data ?? []) as TrashRow[];
    },
    async trashGet(id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const { data, error } = await mine('connector_trash').eq('id', id).maybeSingle();
      if (error) throw noTrash();
      return data as TrashRow | null;
    },
    trashRemove: id => drop('connector_trash', id),
  };
}
