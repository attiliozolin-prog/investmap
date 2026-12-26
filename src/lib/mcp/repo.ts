/** O banco como o conector o enxerga. Implementado em `supabaseRepo`. */
import type { FinancePaymentStatus, FinanceSection } from '../../types';

export interface MonthRow {
  id: string;
  month: string;
  status: string | null;
}

export interface TxRow {
  id: string;
  month_id: string;
  type: string;
  section: FinanceSection;
  description: string;
  value: number | string;
  date: string;
  category: string | null;
  due_day: number | null;
  cpf_cnpj: string | null;
  payment_status: FinancePaymentStatus | null;
  card: string | null;
  notes: string | null;
}

export type NewTxRow = Omit<TxRow, 'id'>;

export interface PortfolioCategoryRow {
  id: string;
  strategy_id: string;
  class_name: string;
  subclass_name: string;
}

export interface AssetRow {
  id: string;
  strategy_id: string;
  category_id: string;
  ticker: string;
  info: string | null;
  invested_value: number | string;
  current_value: number | string;
  quantity: number | string | null;
  avg_price: number | string | null;
  custom_price: number | string | null;
  price_mode: string | null;
  is_archived: boolean | null;
  created_at: string;
}

export interface TradeRow {
  id: string;
  asset_id: string;
  type: 'buy' | 'sell';
  value: number | string;
  quantity: number | string | null;
  price: number | string | null;
  notes: string | null;
  date: string;
}

export interface SellRecordRow {
  id: string;
  asset_id: string;
  asset_ticker: string;
  asset_type: string;
  sell_value: number | string;
  cost_basis: number | string;
  sell_date: string;
  tax_paid: boolean;
  [column: string]: unknown;
}

export type TrashKind = 'lancamento' | 'investimento';

export interface TrashRow {
  id: string;
  kind: TrashKind;
  payload: Record<string, any>;
  deleted_at: string;
}

export interface FinanceRepo {
  months(): Promise<MonthRow[]>;
  categories(): Promise<string[]>;
  monthTransactions(monthId: string): Promise<TxRow[]>;
  /** Contas recorrentes (boleto) ainda não pagas, de todos os meses. */
  openBills(): Promise<TxRow[]>;
  transaction(id: string): Promise<TxRow | null>;
  insert(row: NewTxRow & { id?: string }): Promise<TxRow>;
  /** Marca como pago só se ainda estiver em aberto. `null` se não mudou nada. */
  settle(id: string, fromStatus: FinancePaymentStatus, patch: Partial<NewTxRow>): Promise<TxRow | null>;
  update(id: string, patch: Partial<NewTxRow>): Promise<TxRow | null>;
  remove(id: string): Promise<void>;

  portfolioCategories(): Promise<PortfolioCategoryRow[]>;
  assets(): Promise<AssetRow[]>;
  insertAsset(row: AssetRow): Promise<void>;
  updateAsset(id: string, patch: Partial<AssetRow>): Promise<void>;
  removeAsset(id: string): Promise<void>;
  assetTrades(assetId: string): Promise<TradeRow[]>;
  trade(id: string): Promise<TradeRow | null>;
  insertTrade(row: TradeRow): Promise<void>;
  removeTrade(id: string): Promise<void>;
  /** Vendas registradas no mês (AAAA-MM), para a isenção mensal. */
  sellRecords(month: string): Promise<SellRecordRow[]>;
  insertSellRecord(row: SellRecordRow): Promise<void>;
  removeSellRecord(id: string): Promise<void>;

  trashPut(kind: TrashKind, payload: Record<string, any>): Promise<string>;
  trashList(): Promise<TrashRow[]>;
  trashGet(id: string): Promise<TrashRow | null>;
  trashRemove(id: string): Promise<void>;
}
