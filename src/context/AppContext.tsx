'use client';

import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
} from 'react';
import { Strategy, Asset, StrategyCategory, Transaction, PortfolioSnapshot, SellTaxRecord, FinancialGoal } from '@/types';
import { generateId } from '@/lib/calculations';
import { DEFAULT_STRATEGY_ID, ownStrategyIds } from '@/lib/strategyIds';
import { supabase } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { reportSyncError, reportStaleQuotes, mergeStaleTickers } from '@/lib/syncStatus';
import { isB3Open, lastClosedSessionKey } from '@/lib/marketHours';
import { isCryptoTicker } from '@/lib/cryptoMap';
import { markPriceFresh, selectStaleEnoughToWarn } from '@/lib/priceFreshness';
import { useAuth } from '@/context/AuthContext';
import type { DarfPayment, DarfCode } from '@/lib/taxApuration';

// ============================================
// Default Strategy (onboarding)
// ============================================

const STATIC_DATE = '2026-01-01T00:00:00.000Z';

function makeDefaultStrategy(): Strategy {
  return {
    id: DEFAULT_STRATEGY_ID,
    name: 'Minha Carteira',
    description: 'Estratégia diversificada com foco em dividendos e crescimento',
    deviationTolerance: 3,
    categories: [
      { id: 'cat-1', strategyId: DEFAULT_STRATEGY_ID, className: 'Renda Fixa', subclassName: 'Renda Fixa', targetPercent: 52 },
      { id: 'cat-2', strategyId: DEFAULT_STRATEGY_ID, className: 'Renda Variável', subclassName: 'ETF - Exterior', targetPercent: 20 },
      { id: 'cat-3', strategyId: DEFAULT_STRATEGY_ID, className: 'Renda Variável', subclassName: 'Ações - Dividendos', targetPercent: 16 },
      { id: 'cat-4', strategyId: DEFAULT_STRATEGY_ID, className: 'Renda Variável', subclassName: 'FIIs', targetPercent: 12 },
    ],
    createdAt: STATIC_DATE,
    updatedAt: STATIC_DATE,
  };
}

// ============================================
// Context Types
// ============================================

interface AppContextType {
  hasCompletedOnboarding: boolean;
  completeOnboarding: (categories: Omit<StrategyCategory, 'id' | 'strategyId'>[]) => void;
  strategies: Strategy[];
  activeStrategyId: string;
  activeStrategy: Strategy | null;
  assets: Asset[];
  activeAssets: Asset[];
  transactions: Transaction[];
  snapshots: PortfolioSnapshot[];
  sellTaxRecords: SellTaxRecord[];
  dbSynced: boolean;

  createStrategy: (data: Omit<Strategy, 'id' | 'createdAt' | 'updatedAt' | 'categories'>) => Strategy;
  updateStrategy: (id: string, data: Partial<Strategy>) => void;
  deleteStrategy: (id: string) => void;
  setActiveStrategy: (id: string) => void;

  addCategory: (data: Omit<StrategyCategory, 'id' | 'strategyId'>) => StrategyCategory;
  updateCategory: (id: string, data: Partial<StrategyCategory>) => void;
  deleteCategory: (id: string) => void;

  addAsset: (data: Omit<Asset, 'id' | 'updatedAt' | 'createdAt'>, opts?: { skipInitialTransaction?: boolean }) => Asset;
  updateAsset: (id: string, data: Partial<Asset>) => void;
  deleteAsset: (id: string) => void;

  addTransaction: (data: Omit<Transaction, 'id'> & { date?: string }) => void;
  deleteTransaction: (id: string) => void;
  updateTransaction: (id: string, data: Pick<Transaction, 'notes'>) => void;
  saveSnapshot: (snapshot: Omit<PortfolioSnapshot, 'id'>) => void;

  addSellTaxRecord: (record: Omit<SellTaxRecord, 'id' | 'createdAt'>) => void;
  updateSellTaxRecord: (id: string, data: Partial<SellTaxRecord>) => void;

  // Pagamentos de DARF (um por competência × código) — ver lib/taxApuration.ts
  darfPayments: DarfPayment[];
  addDarfPayment: (data: Omit<DarfPayment, 'id' | 'createdAt'>) => void;
  /** Desfaz o pagamento de um mês/código (inclui marcações do modelo antigo, por venda) */
  removeDarfPayments: (period: string, darfCode: DarfCode) => void;

  // Financial Goals
  goals: FinancialGoal[];
  activeGoal: FinancialGoal | null;
  addGoal: (data: Omit<FinancialGoal, 'id' | 'createdAt' | 'updatedAt'>) => void;
  updateGoal: (id: string, data: Partial<FinancialGoal>) => void;
  deleteGoal: (id: string) => void;

  syncPrices: (force?: boolean) => Promise<void>;
  isSyncingPrices: boolean;
  lastPriceSyncAt: Date | null;

  importData: (strategies: Strategy[], assets: Asset[], transactions?: Transaction[], snapshots?: PortfolioSnapshot[]) => void;
}

// ============================================
// LocalStorage helpers (fallback offline)
// ============================================

function getStorageKey(key: string, userId?: string): string {
  const prefix = userId ? `investmap_u_${userId}` : 'investmap_guest';
  return `${prefix}_${key}`;
}

function loadFromStorage<T>(key: string, fallback: T, userId?: string): T {
  try {
    const fullKey = getStorageKey(key, userId);
    const raw = localStorage.getItem(fullKey);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}

function saveToStorage<T>(key: string, data: T, userId?: string): void {
  try { 
    const fullKey = getStorageKey(key, userId);
    localStorage.setItem(fullKey, JSON.stringify(data)); 
  } catch { /* ignore */ }
}

function clearStorage(userId?: string): void {
  const prefix = userId ? `investmap_u_${userId}` : 'investmap_guest';
  const keys = ['onboarding', 'strategies', 'active', 'assets', 'transactions', 'snapshots'];
  keys.forEach(k => localStorage.removeItem(`${prefix}_${k}`));
}

// ============================================
// Supabase Helpers — converte snake_case ↔ camelCase
// ============================================

function dbStrategyToApp(row: any, categories: StrategyCategory[]): Strategy {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    deviationTolerance: Number(row.deviation_tolerance),
    categories: categories.filter(c => c.strategyId === row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function dbCategoryToApp(row: any): StrategyCategory {
  return {
    id: row.id,
    strategyId: row.strategy_id,
    className: row.class_name,
    subclassName: row.subclass_name,
    targetPercent: Number(row.target_percent),
  };
}

function dbAssetToApp(row: any): Asset {
  return {
    id: row.id,
    strategyId: row.strategy_id,
    categoryId: row.category_id,
    ticker: row.ticker,
    info: row.info ?? '',
    investedValue: Number(row.invested_value),
    currentValue: Number(row.current_value),
    quantity: row.quantity != null ? Number(row.quantity) : undefined,
    avgPrice: row.avg_price != null ? Number(row.avg_price) : undefined,
    customPrice: row.custom_price != null ? Number(row.custom_price) : undefined,
    priceMode: (row.price_mode as 'auto' | 'manual') ?? 'auto',
    isArchived: row.is_archived ?? false,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function dbTransactionToApp(row: any): Transaction {
  return {
    id: row.id,
    assetId: row.asset_id,
    type: row.type,
    value: Number(row.value),
    notes: row.notes ?? '',
    date: row.date,
  };
}

function dbSnapshotToApp(row: any): PortfolioSnapshot {
  return {
    id: row.id,
    strategyId: row.strategy_id,
    date: row.date,
    totalValue: Number(row.total_value),
    totalInvested: Number(row.total_invested),
    profitLoss: Number(row.profit_loss),
  };
}

// ============================================
// Context
// ============================================

const AppContext = createContext<AppContextType | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const defaultStrategy = makeDefaultStrategy();

  const [hasCompletedOnboarding, setHasCompletedOnboarding] = useState(false);
  const [strategies, setStrategies] = useState<Strategy[]>([defaultStrategy]);
  const [activeStrategyId, setActiveStrategyId] = useState<string>(DEFAULT_STRATEGY_ID);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [snapshots, setSnapshots] = useState<PortfolioSnapshot[]>([]);
  const [sellTaxRecords, setSellTaxRecords] = useState<SellTaxRecord[]>([]);
  const [goals, setGoals] = useState<FinancialGoal[]>([]);
  const [darfPayments, setDarfPayments] = useState<DarfPayment[]>([]);
  const [mounted, setMounted] = useState(false);
  const [dbSynced, setDbSynced] = useState(false);
  const [isSyncingPrices, setIsSyncingPrices] = useState(false);
  const [lastPriceSyncAt, setLastPriceSyncAt] = useState<Date | null>(null);

  // Refs para garantir que syncPrices sempre acesse o estado mais recente
  // sem stale closure (evita recapturar assets[] antigo na closure do setInterval)
  const assetsRef = useRef<Asset[]>([]);
  const userRef = useRef(user);
  const sellTaxRecordsRef = useRef<SellTaxRecord[]>([]);
  sellTaxRecordsRef.current = sellTaxRecords;
  const isSyncingRef = useRef(false);

  // ============================================
  // Monitora mudança de usuário (LogOut ou Switch)
  // ============================================
  useEffect(() => {
    if (!mounted) return;

    if (!user) {
      // Se deslogou → volta para os dados de GUEST (visitante)
      setDbSynced(false);
      const storedOnboarding = loadFromStorage<boolean>('onboarding', false);
      const stored = loadFromStorage<Strategy[]>('strategies', [defaultStrategy]);
      const storedActive = loadFromStorage<string>('active', DEFAULT_STRATEGY_ID);
      const storedAssets = loadFromStorage<Asset[]>('assets', []);
      const storedTransactions = loadFromStorage<Transaction[]>('transactions', []);
      const storedSnapshots = loadFromStorage<PortfolioSnapshot[]>('snapshots', []);

      setHasCompletedOnboarding(storedOnboarding);
      setStrategies(stored.length > 0 ? stored : [defaultStrategy]);
      setActiveStrategyId(storedActive);
      setAssets(storedAssets);
      setTransactions(storedTransactions);
      setSnapshots(storedSnapshots);
      // Visitante não tem registros de IR — limpa os da conta anterior
      setSellTaxRecords([]);
      setDarfPayments([]);
    } else {
      // Se logou → carrega o cache específico DESTE usuário primeiro
      const userId = user.id;
      const storedOnboarding = loadFromStorage<boolean>('onboarding', false, userId);
      const stored = loadFromStorage<Strategy[]>('strategies', [defaultStrategy], userId);
      const storedActive = loadFromStorage<string>('active', DEFAULT_STRATEGY_ID, userId);
      const storedAssets = loadFromStorage<Asset[]>('assets', [], userId);
      const storedTransactions = loadFromStorage<Transaction[]>('transactions', [], userId);
      const storedSnapshots = loadFromStorage<PortfolioSnapshot[]>('snapshots', [], userId);

      setHasCompletedOnboarding(storedOnboarding);
      if (stored.length > 0) setStrategies(stored);
      setActiveStrategyId(storedActive);
      setAssets(storedAssets);
      setTransactions(storedTransactions);
      setSnapshots(storedSnapshots);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, mounted]);

  // Carrega inicial (apenas visitante ou cache antigo se houver)
  useEffect(() => {
    if (user) return; // Se já logar direto (session), o outro useEffect resolve
    
    // Suporte a migração: verifica chaves antigas (sem prefixo) e move para 'guest'
    const legacyKeys = ['investmap_onboarding', 'investmap_strategies', 'investmap_active', 'investmap_assets', 'investmap_transactions', 'investmap_snapshots'];
    let migrationHappened = false;
    
    legacyKeys.forEach(lk => {
      const val = localStorage.getItem(lk);
      if (val) {
        const key = lk.replace('investmap_', '');
        localStorage.setItem(getStorageKey(key), val);
        localStorage.removeItem(lk);
        migrationHappened = true;
      }
    });

    if (migrationHappened) {
      // Re-trigger load
      const storedOnboarding = loadFromStorage<boolean>('onboarding', false);
      const stored = loadFromStorage<Strategy[]>('strategies', [defaultStrategy]);
      setHasCompletedOnboarding(storedOnboarding);
      setStrategies(stored.length > 0 ? stored : [defaultStrategy]);
    }

    setMounted(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ============================================
  // Quando usuário autentica → sincroniza com Supabase
  // ============================================
  useEffect(() => {
    if (!user || !mounted) return;

    async function syncFromDB() {
      const userId = user!.id;

      // Busca estratégias
      const { data: strRows, error: strErr } = await supabase
        .from('strategies')
        .select('*')
        .eq('user_id', userId)
        .order('created_at');

      if (strErr) { console.error('Erro ao carregar estratégias:', strErr); return; }

      // Busca categorias
      const { data: catRows } = await supabase
        .from('strategy_categories')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order');

      // Busca ativos
      const { data: assetRows } = await supabase
        .from('assets')
        .select('*')
        .eq('user_id', userId);

      // Busca transações
      const { data: txRows } = await fetchAllRows((from, to) => supabase
        .from('transactions')
        .select('*')
        .eq('user_id', userId)
        .order('date', { ascending: false })
        .order('id')
        .range(from, to));

      // Busca snapshots
      const { data: snapRows } = await fetchAllRows((from, to) => supabase
        .from('portfolio_snapshots')
        .select('*')
        .eq('user_id', userId)
        .order('date')
        .order('id')
        .range(from, to));

      // Busca registros de IR em vendas
      const { data: taxRows } = await fetchAllRows((from, to) => supabase
        .from('sell_tax_records')
        .select('*')
        .eq('user_id', userId)
        .order('sell_date', { ascending: false })
        .order('id')
        .range(from, to));

      // Pagamentos de DARF — tabela nova: se a migração ainda não rodou,
      // degrada para o modelo antigo (pagamento marcado em cada venda).
      const { data: darfRows, error: darfErr } = await supabase
        .from('tax_darf_payments')
        .select('*')
        .eq('user_id', userId);
      if (darfErr) console.warn('tax_darf_payments indisponível (rode a migração SQL):', darfErr.message);
      const appDarfPayments: DarfPayment[] = (darfRows ?? []).map((r: any) => ({
        id: r.id,
        period: r.period,
        darfCode: r.darf_code as DarfCode,
        amount: Number(r.amount),
        paidAt: r.paid_at,
        createdAt: r.created_at,
      }));

      const appCategories = (catRows ?? []).map(dbCategoryToApp);
      const appAssets = (assetRows ?? []).map(dbAssetToApp);
      const appTransactions = (txRows ?? []).map(dbTransactionToApp);
      const appSnapshots = (snapRows ?? []).map(dbSnapshotToApp);
      const appTaxRecords: SellTaxRecord[] = (taxRows ?? []).map((r: any) => ({
        id: r.id,
        assetId: r.asset_id,
        assetTicker: r.asset_ticker,
        sellValue: Number(r.sell_value),
        costBasis: Number(r.cost_basis),
        profitLoss: Number(r.profit_loss),
        assetType: r.asset_type,
        taxRate: Number(r.tax_rate),
        taxDue: Number(r.tax_due),
        isExempt: r.is_exempt,
        exemptReason: r.exempt_reason ?? undefined,
        isLoss: r.is_loss,
        lossUsedForCompensation: Number(r.loss_used_for_compensation),
        taxPaid: r.tax_paid,
        taxPaidAt: r.tax_paid_at ?? undefined,
        darfPeriod: r.darf_period ?? undefined,
        notes: r.notes ?? undefined,
        sellDate: r.sell_date,
        createdAt: r.created_at,
      }));

      if ((strRows ?? []).length > 0) {
        // Usuário tem dados no banco — usa eles como fonte de verdade
        const appStrategies = (strRows ?? []).map(r => dbStrategyToApp(r, appCategories));
        const firstId = appStrategies[0].id;

        setStrategies(appStrategies);
        
        // Prioriza a estratégia com updatedAt mais recente do Banco de Dados
        const sortedStrats = [...appStrategies].sort((a,b) => 
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        );
        const mostRecentId = sortedStrats[0]?.id || firstId;

        setActiveStrategyId(mostRecentId);
        setAssets(appAssets);
        setTransactions(appTransactions);
        setSnapshots(appSnapshots);
        setSellTaxRecords(appTaxRecords);
        setDarfPayments(appDarfPayments);
        setHasCompletedOnboarding(true);

        // Busca metas
        const { data: goalRows } = await supabase
          .from('financial_goals')
          .select('*')
          .eq('user_id', userId)
          .order('created_at');
        const appGoals: FinancialGoal[] = (goalRows ?? []).map((r: any) => ({
          id: r.id,
          strategyId: r.strategy_id,
          title: r.title,
          emoji: r.emoji ?? '🎯',
          targetValue: Number(r.target_value),
          monthlyContribution: r.monthly_contribution != null ? Number(r.monthly_contribution) : undefined,
          monthlyReturnRate: r.monthly_return_rate != null ? Number(r.monthly_return_rate) : undefined,
          isAchieved: r.is_achieved ?? false,
          achievedAt: r.achieved_at ?? undefined,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }));
        setGoals(appGoals);

        saveToStorage('investmap_onboarding', true);
      } else {
        // Usuário novo — verifica se tem dados de GUEST (visitante) para migrar
        const guestStrategies = loadFromStorage<Strategy[]>('strategies', []);
        const guestAssets = loadFromStorage<Asset[]>('assets', []);
        const hasRealData = guestStrategies.some(s => s.id !== DEFAULT_STRATEGY_ID) || guestAssets.length > 0;

        if (hasRealData) {
          // Migra dados de visitante para o banco
          const migrated = await migrateLocalDataToDB(userId, guestStrategies, guestAssets);
          // A tela passa a usar os mesmos ids que foram gravados no banco.
          setStrategies(migrated.strategies);
          setAssets(migrated.assets);
          setActiveStrategyId(prev => migrated.idMap[prev] ?? prev);
          // Limpa os dados de visitante após migrar para evitar duplicidade em outras contas
          clearStorage();
        }
      }

      setDbSynced(true);
    }

    syncFromDB();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, mounted]);

  // ============================================
  // Migração: localStorage → Supabase (primeira vez)
  // ============================================
  async function migrateLocalDataToDB(userId: string, guestStrategies: Strategy[], guestAssets: Asset[]) {
    // A estratégia de exemplo ganha um id só dela antes de ir para o banco.
    const migrated = ownStrategyIds(guestStrategies, guestAssets);
    const { strategies: localStrategies, assets: localAssets } = migrated;
    for (const s of localStrategies) {
      await supabase.from('strategies').upsert({
        id: s.id,
        user_id: userId,
        name: s.name,
        description: s.description ?? '',
        deviation_tolerance: s.deviationTolerance,
        created_at: s.createdAt,
        updated_at: s.updatedAt,
      });

      for (let i = 0; i < s.categories.length; i++) {
        const c = s.categories[i];
        await supabase.from('strategy_categories').upsert({
          id: c.id,
          strategy_id: s.id,
          user_id: userId,
          class_name: c.className,
          subclass_name: c.subclassName,
          target_percent: c.targetPercent,
          sort_order: i,
        });
      }
    }

    for (const a of localAssets) {
      await supabase.from('assets').upsert({
        id: a.id,
        strategy_id: a.strategyId,
        category_id: a.categoryId,
        user_id: userId,
        ticker: a.ticker,
        info: a.info ?? '',
        invested_value: a.investedValue,
        current_value: a.currentValue,
        updated_at: a.updatedAt,
      });
    }
    return migrated;
  }

  // ============================================
  // Persiste localStorage (Offline Fallback & Cache Rápido)
  // ============================================
  useEffect(() => { if (mounted) saveToStorage('onboarding', hasCompletedOnboarding, user?.id); }, [hasCompletedOnboarding, mounted, user?.id]);
  useEffect(() => { if (mounted) saveToStorage('strategies', strategies, user?.id); }, [strategies, mounted, user?.id]);
  useEffect(() => { if (mounted) saveToStorage('active', activeStrategyId, user?.id); }, [activeStrategyId, mounted, user?.id]);
  useEffect(() => { if (mounted) saveToStorage('assets', assets, user?.id); }, [assets, mounted, user?.id]);
  useEffect(() => { if (mounted) saveToStorage('transactions', transactions, user?.id); }, [transactions, mounted, user?.id]);
  useEffect(() => { if (mounted) saveToStorage('snapshots', snapshots, user?.id); }, [snapshots, mounted, user?.id]);

  // Mantém refs sempre sincronizadas com o estado mais recente
  useEffect(() => { assetsRef.current = assets; }, [assets]);
  useEffect(() => { userRef.current = user; }, [user]);

  const activeStrategy = useMemo(() => 
    strategies.find((s) => s.id === activeStrategyId) ?? null,
  [strategies, activeStrategyId]);

  // Ativos ativos — encerrados (isArchived) ficam no array `assets` mas NÃO aparecem na UI principal
  const activeAssets = useMemo(() => 
    assets.filter((a) => a.strategyId === activeStrategyId && !a.isArchived),
  [assets, activeStrategyId]);

  // ============================================
  // Onboarding
  // ============================================
  const completeOnboarding = useCallback(async (categories: Omit<StrategyCategory, 'id' | 'strategyId'>[]) => {
    // A estratégia de exemplo ganha um id só dela ao concluir o onboarding,
    // para que contas diferentes não disputem o mesmo id no banco.
    const sid = activeStrategyId === DEFAULT_STRATEGY_ID ? generateId() : activeStrategyId;
    const newCats: StrategyCategory[] = categories.map((c, i) => ({
      ...c,
      id: generateId(),
      strategyId: sid,
    }));

    setStrategies((prev) =>
      prev.map((s) =>
        s.id === activeStrategyId
          ? { ...s, id: sid, categories: newCats, updatedAt: new Date().toISOString() }
          : s
      )
    );
    if (sid !== activeStrategyId) {
      setAssets(prev => prev.map(a => a.strategyId === activeStrategyId ? { ...a, strategyId: sid } : a));
      setActiveStrategyId(sid);
    }
    setHasCompletedOnboarding(true);

    // Persiste no banco se autenticado
    if (user) {
      const strat = strategies.find(s => s.id === activeStrategyId);
      if (strat) {
        await supabase.from('strategies').upsert({
          id: sid,
          user_id: user.id,
          name: strat.name,
          description: strat.description ?? '',
          deviation_tolerance: strat.deviationTolerance,
          created_at: strat.createdAt,
          updated_at: new Date().toISOString(),
        });
      }
      for (let i = 0; i < newCats.length; i++) {
        const c = newCats[i];
        await supabase.from('strategy_categories').upsert({
          id: c.id,
          strategy_id: sid,
          user_id: user.id,
          class_name: c.className,
          subclass_name: c.subclassName,
          target_percent: c.targetPercent,
          sort_order: i,
        });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStrategyId, user, strategies]);

  // ============================================
  // Strategy CRUD
  // ============================================
  const createStrategy = useCallback((data: Omit<Strategy, 'id' | 'createdAt' | 'updatedAt' | 'categories'>): Strategy => {
    const now = new Date().toISOString();
    const newStrategy: Strategy = { ...data, id: generateId(), categories: [], createdAt: now, updatedAt: now };
    setStrategies((prev) => [...prev, newStrategy]);

    if (user) {
      supabase.from('strategies').insert({
        id: newStrategy.id,
        user_id: user.id,
        name: newStrategy.name,
        description: newStrategy.description ?? '',
        deviation_tolerance: newStrategy.deviationTolerance,
        created_at: now,
        updated_at: now,
      }).then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
    return newStrategy;
  }, [user]);

  const updateStrategy = useCallback((id: string, data: Partial<Strategy>) => {
    const now = new Date().toISOString();
    setStrategies((prev) => prev.map((s) => s.id === id ? { ...s, ...data, updatedAt: now } : s));

    if (user) {
      supabase.from('strategies').update({
        name: data.name,
        description: data.description,
        deviation_tolerance: data.deviationTolerance,
        updated_at: now,
      }).eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [user]);

  const deleteStrategy = useCallback((id: string) => {
    setStrategies((prev) => prev.filter((s) => s.id !== id));
    setAssets((prev) => prev.filter((a) => a.strategyId !== id));

    if (user) {
      supabase.from('strategies').delete().eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [user]);

  const setActiveStrategy = useCallback((id: string) => { 
    setActiveStrategyId(id); 
    if (user) {
      // Atualiza o updatedAt no banco para marcar como a "última usada"
      supabase.from('strategies')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('salvar carteira ativa', error); });
    }
  }, [user]);

  // ============================================
  // Category CRUD
  // ============================================
  const addCategory = useCallback((data: Omit<StrategyCategory, 'id' | 'strategyId'>) => {
    const newCat: StrategyCategory = { ...data, id: generateId(), strategyId: activeStrategyId };
    setStrategies((prev) => prev.map((s) =>
      s.id === activeStrategyId
        ? { ...s, categories: [...s.categories, newCat], updatedAt: new Date().toISOString() }
        : s
    ));

    if (user) {
      supabase.from('strategy_categories').insert({
        id: newCat.id,
        strategy_id: activeStrategyId,
        user_id: user.id,
        class_name: newCat.className,
        subclass_name: newCat.subclassName,
        target_percent: newCat.targetPercent,
        sort_order: 99,
      }).then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }

    return newCat;
  }, [activeStrategyId, user]);

  const updateCategory = useCallback((id: string, data: Partial<StrategyCategory>) => {
    setStrategies((prev) => prev.map((s) =>
      s.id === activeStrategyId
        ? { ...s, categories: s.categories.map((c) => c.id === id ? { ...c, ...data } : c), updatedAt: new Date().toISOString() }
        : s
    ));

    if (user) {
      supabase.from('strategy_categories').update({
        class_name: data.className,
        subclass_name: data.subclassName,
        target_percent: data.targetPercent,
      }).eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [activeStrategyId, user]);

  const deleteCategory = useCallback((id: string) => {
    setStrategies((prev) => prev.map((s) =>
      s.id === activeStrategyId
        ? { ...s, categories: s.categories.filter((c) => c.id !== id), updatedAt: new Date().toISOString() }
        : s
    ));
    setAssets((prev) => prev.filter((a) => a.categoryId !== id));

    if (user) {
      supabase.from('strategy_categories').delete().eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [activeStrategyId, user]);

  // ============================================
  // Asset CRUD
  // ============================================
  const addAsset = useCallback((data: Omit<Asset, 'id' | 'updatedAt'>, opts?: { skipInitialTransaction?: boolean }) => {
    const now = new Date().toISOString();
    const newAsset: Asset = { ...data, id: generateId(), createdAt: now, updatedAt: now };
    setAssets((prev) => [...prev, newAsset]);

    if (user) {
      supabase.from('assets').insert({
        id: newAsset.id,
        strategy_id: newAsset.strategyId,
        category_id: newAsset.categoryId,
        user_id: user.id,
        ticker: newAsset.ticker,
        info: newAsset.info ?? '',
        invested_value: newAsset.investedValue,
        current_value: newAsset.currentValue,
        quantity: newAsset.quantity ?? null,
        avg_price: newAsset.avgPrice ?? null,
        custom_price: newAsset.customPrice ?? null,
        price_mode: newAsset.priceMode ?? 'auto',
        is_archived: false,
        created_at: now,
        updated_at: now,
      }).then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }

    // Primeira transação automática (pulada na importação B3, que insere as transações reais)
    if (!opts?.skipInitialTransaction) {
      const firstTx: Transaction = { id: generateId(), assetId: newAsset.id, type: 'buy', value: newAsset.investedValue, date: now };
      setTransactions((prev) => [...prev, firstTx]);

      if (user) {
        supabase.from('transactions').insert({
          id: firstTx.id,
          asset_id: firstTx.assetId,
          user_id: user.id,
          type: 'buy',
          value: firstTx.value,
          date: now,
        }).then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
      }
    }

    return newAsset;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const updateAsset = useCallback((id: string, data: Partial<Asset>) => {
    const now = new Date().toISOString();
    setAssets((prev) => prev.map((a) => a.id === id ? { ...a, ...data, updatedAt: now } : a));

    if (user) {
      supabase.from('assets').update({
        ticker: data.ticker,
        info: data.info,
        category_id: data.categoryId,
        invested_value: data.investedValue,
        current_value: data.currentValue,
        quantity: data.quantity !== undefined ? (data.quantity ?? null) : undefined,
        avg_price: data.avgPrice !== undefined ? (data.avgPrice ?? null) : undefined,
        custom_price: data.customPrice !== undefined ? (data.customPrice ?? null) : undefined,
        price_mode: data.priceMode !== undefined ? data.priceMode : undefined,
        is_archived: data.isArchived !== undefined ? data.isArchived : undefined,
        updated_at: now,
      }).eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [user]);

  const deleteAsset = useCallback((id: string) => {
    setAssets((prev) => prev.filter((a) => a.id !== id));
    setTransactions((prev) => prev.filter((t) => t.assetId !== id));

    if (user) {
      supabase.from('assets').delete().eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [user]);

  // ============================================
  // Transaction
  // ============================================
  const addTransaction = useCallback((data: Omit<Transaction, 'id'> & { date?: string }) => {
    const now = new Date().toISOString();
    const txDate = data.date || now;
    const newTx: Transaction = { ...data, id: generateId(), date: txDate };
    setTransactions((prev) => [...prev, newTx]);

    if (user) {
      supabase.from('transactions').insert({
        id: newTx.id,
        asset_id: newTx.assetId,
        user_id: user.id,
        type: newTx.type,
        value: newTx.value,
        notes: newTx.notes ?? '',
        date: txDate,
      }).then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [user]);

  const deleteTransaction = useCallback((id: string) => {
    setTransactions((prev) => {
      const toDelete = prev.find(t => t.id === id);
      if (!toDelete) return prev;

      const remaining = prev.filter(t => t.id !== id);

      // Recalcula o investedValue do ativo via replay das transações restantes
      const assetTransactions = remaining
        .filter(t => t.assetId === toDelete.assetId)
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

      let newInvested = 0;
      for (const tx of assetTransactions) {
        if (tx.type === 'buy') {
          newInvested += tx.value;
        } else {
          // PME correto: fração vendida = valor recebido / custo total ANTES da venda
          if (newInvested > 0) {
            const fractionSold = Math.min(tx.value / newInvested, 1);
            newInvested -= newInvested * fractionSold;
          } else {
            newInvested = 0;
          }
        }
      }
      newInvested = Math.max(0, newInvested);

      setAssets(prevAssets =>
        prevAssets.map(a =>
          a.id === toDelete.assetId
            ? { ...a, investedValue: newInvested, updatedAt: new Date().toISOString() }
            : a
        )
      );

      if (user) {
        supabase.from('transactions').delete().eq('id', id).eq('user_id', user.id)
          .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
        supabase.from('assets').update({
          invested_value: newInvested,
          updated_at: new Date().toISOString(),
        }).eq('id', toDelete.assetId).eq('user_id', user.id)
          .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
      }

      return remaining;
    });
  }, [user]);

  const updateTransaction = useCallback((id: string, data: Pick<Transaction, 'notes'>) => {
    setTransactions(prev => prev.map(t => t.id === id ? { ...t, ...data } : t));
    if (user) {
      supabase.from('transactions').update({ notes: data.notes ?? '' })
        .eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [user]);

  // ============================================
  // Snapshot
  // ============================================
  const saveSnapshot = useCallback((data: Omit<PortfolioSnapshot, 'id'>) => {
    const newSnap: PortfolioSnapshot = { ...data, id: generateId() };
    setSnapshots((prev) => {
      const existingIndex = prev.findIndex(s => s.strategyId === data.strategyId && s.date === data.date);
      if (existingIndex >= 0) {
        const arr = [...prev];
        arr[existingIndex] = { ...arr[existingIndex], ...newSnap };
        return arr;
      }
      return [...prev, newSnap];
    });

    if (user) {
      supabase.from('portfolio_snapshots').upsert({
        id: newSnap.id,
        strategy_id: newSnap.strategyId,
        user_id: user.id,
        date: newSnap.date,
        total_value: newSnap.totalValue,
        total_invested: newSnap.totalInvested,
        profit_loss: newSnap.profitLoss,
      }, { onConflict: 'strategy_id,date' })
        .then(({ error }) => { if (error) reportSyncError('escrita no banco', error); });
    }
  }, [user]);

  // ============================================
  // Financial Goals CRUD
  // ============================================
  const addGoal = useCallback(async (data: Omit<FinancialGoal, 'id' | 'createdAt' | 'updatedAt'>) => {
    const now = new Date().toISOString();
    const newGoal: FinancialGoal = { ...data, id: generateId(), createdAt: now, updatedAt: now };
    setGoals(prev => [...prev, newGoal]);

    if (user) {
      supabase.from('financial_goals').insert({
        id: newGoal.id,
        user_id: user.id,
        strategy_id: newGoal.strategyId,
        title: newGoal.title,
        emoji: newGoal.emoji,
        target_value: newGoal.targetValue,
        monthly_contribution: newGoal.monthlyContribution ?? null,
        monthly_return_rate: newGoal.monthlyReturnRate ?? null,
        is_achieved: newGoal.isAchieved,
        achieved_at: newGoal.achievedAt ?? null,
        created_at: now,
        updated_at: now,
      }).then(({ error }) => { if (error) reportSyncError('addGoal', error); });
    }
  }, [user]);

  const updateGoal = useCallback(async (id: string, data: Partial<FinancialGoal>) => {
    const now = new Date().toISOString();
    setGoals(prev => prev.map(g => g.id === id ? { ...g, ...data, updatedAt: now } : g));

    if (user) {
      const payload: Record<string, unknown> = { updated_at: now };
      if (data.title !== undefined)              payload.title = data.title;
      if (data.emoji !== undefined)              payload.emoji = data.emoji;
      if (data.targetValue !== undefined)        payload.target_value = data.targetValue;
      if (data.monthlyContribution !== undefined) payload.monthly_contribution = data.monthlyContribution ?? null;
      if (data.monthlyReturnRate !== undefined)  payload.monthly_return_rate = data.monthlyReturnRate ?? null;
      if (data.isAchieved !== undefined)         payload.is_achieved = data.isAchieved;
      if (data.achievedAt !== undefined)         payload.achieved_at = data.achievedAt ?? null;

      supabase.from('financial_goals').update(payload).eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('updateGoal', error); });
    }
  }, [user]);

  const deleteGoal = useCallback(async (id: string) => {
    setGoals(prev => prev.filter(g => g.id !== id));
    if (user) {
      supabase.from('financial_goals').delete().eq('id', id).eq('user_id', user.id)
        .then(({ error }) => { if (error) reportSyncError('deleteGoal', error); });
    }
  }, [user]);

  // ============================================
  // SellTaxRecord CRUD
  // ============================================
  const addSellTaxRecord = useCallback((data: Omit<SellTaxRecord, 'id' | 'createdAt'>) => {
    if (!user) return;
    const now = new Date().toISOString();
    const newRec: SellTaxRecord = { ...data, id: crypto.randomUUID(), createdAt: now };
    setSellTaxRecords(prev => [...prev, newRec]);
    supabase.from('sell_tax_records').insert({
      id: newRec.id,
      user_id: user.id,
      asset_id: newRec.assetId,
      asset_ticker: newRec.assetTicker,
      sell_value: newRec.sellValue,
      cost_basis: newRec.costBasis,
      profit_loss: newRec.profitLoss,
      asset_type: newRec.assetType,
      tax_rate: newRec.taxRate,
      tax_due: newRec.taxDue,
      is_exempt: newRec.isExempt,
      exempt_reason: newRec.exemptReason ?? null,
      is_loss: newRec.isLoss,
      loss_used_for_compensation: newRec.lossUsedForCompensation,
      tax_paid: newRec.taxPaid,
      tax_paid_at: newRec.taxPaidAt ?? null,
      darf_period: newRec.darfPeriod ?? null,
      notes: newRec.notes ?? null,
      sell_date: newRec.sellDate,
    }).then(({ error }) => { if (error) reportSyncError('sell_tax_records insert', error); });
  }, [user]);

  const updateSellTaxRecord = useCallback((id: string, data: Partial<SellTaxRecord>) => {
    setSellTaxRecords(prev => prev.map(r => r.id === id ? { ...r, ...data } : r));
    const payload: Record<string, unknown> = {};
    if (data.taxPaid !== undefined)   payload.tax_paid = data.taxPaid;
    if (data.taxPaidAt !== undefined) payload.tax_paid_at = data.taxPaidAt;
    if (data.notes !== undefined)     payload.notes = data.notes;
    if (data.lossUsedForCompensation !== undefined) payload.loss_used_for_compensation = data.lossUsedForCompensation;
    // Correções feitas na página de Impostos (custo pendente, tipo tributário)
    if (data.costBasis !== undefined)    payload.cost_basis = data.costBasis;
    if (data.profitLoss !== undefined)   payload.profit_loss = data.profitLoss;
    if (data.isLoss !== undefined)       payload.is_loss = data.isLoss;
    if (data.assetType !== undefined)    payload.asset_type = data.assetType;
    if (data.taxRate !== undefined)      payload.tax_rate = data.taxRate;
    if (data.taxDue !== undefined)       payload.tax_due = data.taxDue;
    if (data.isExempt !== undefined)     payload.is_exempt = data.isExempt;
    if ('exemptReason' in data)          payload.exempt_reason = data.exemptReason ?? null;
    if (Object.keys(payload).length > 0 && user) {
      supabase.from('sell_tax_records').update(payload).eq('id', id)
        .then(({ error }) => { if (error) reportSyncError('sell_tax_records update', error); });
    }
  }, [user]);

  // ============================================
  // DARF payments
  // ============================================
  const addDarfPayment = useCallback((data: Omit<DarfPayment, 'id' | 'createdAt'>) => {
    if (!user) return;
    const newPay: DarfPayment = { ...data, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    setDarfPayments(prev => [...prev, newPay]);
    supabase.from('tax_darf_payments').insert({
      id: newPay.id,
      user_id: user.id,
      period: newPay.period,
      darf_code: newPay.darfCode,
      amount: newPay.amount,
      paid_at: newPay.paidAt,
    }).then(({ error }) => { if (error) reportSyncError('tax_darf_payments insert', error); });
  }, [user]);

  const removeDarfPayments = useCallback((period: string, darfCode: DarfCode) => {
    if (!user) return;
    setDarfPayments(prev => prev.filter(p => !(p.period === period && p.darfCode === darfCode)));
    supabase.from('tax_darf_payments').delete()
      .eq('user_id', user.id).eq('period', period).eq('darf_code', darfCode)
      .then(({ error }) => { if (error) reportSyncError('tax_darf_payments delete', error); });

    // Marcações do modelo antigo (taxPaid em cada venda) também contam como
    // pagamento na apuração — desfazer o mês precisa limpá-las.
    const codeTypes = darfCode === '4600' ? ['crypto'] : ['acao', 'etf', 'bdr', 'fii'];
    const legacyIds = sellTaxRecordsRef.current
      .filter(r => r.sellDate.startsWith(period) && codeTypes.includes(r.assetType) && r.taxPaid)
      .map(r => r.id);
    if (legacyIds.length === 0) return;
    setSellTaxRecords(prev => prev.map(r => legacyIds.includes(r.id) ? { ...r, taxPaid: false, taxPaidAt: undefined } : r));
    supabase.from('sell_tax_records').update({ tax_paid: false, tax_paid_at: null })
      .in('id', legacyIds).eq('user_id', user.id)
      .then(({ error }) => { if (error) reportSyncError('sell_tax_records update', error); });
  }, [user]);

  // ============================================
  // Import
  // ============================================
  const importData = useCallback((
    importedStrategies: Strategy[],
    importedAssets: Asset[],
    importedTransactions?: Transaction[],
    importedSnapshots?: PortfolioSnapshot[]
  ) => {
    setStrategies((prev) => {
      const ids = new Set(prev.map(s => s.id));
      return [...prev, ...importedStrategies.filter(s => !ids.has(s.id))];
    });
    setAssets((prev) => {
      const ids = new Set(prev.map(a => a.id));
      return [...prev, ...importedAssets.filter(a => !ids.has(a.id))];
    });
    if (importedTransactions) {
      setTransactions((prev) => {
        const ids = new Set(prev.map(t => t.id));
        return [...prev, ...importedTransactions.filter(t => !ids.has(t.id))];
      });
    }
    if (importedSnapshots) {
      setSnapshots((prev) => {
        const ids = new Set(prev.map(s => s.id));
        return [...prev, ...importedSnapshots.filter(s => !ids.has(s.id))];
      });
    }
  }, []);

  // ============================================
  // Sync de Preços — Brapi batch
  // Usa refs para sempre ler o estado mais recente,
  // evitando stale closure quando chamado via setInterval
  // ============================================
  // Cadência mínima entre syncs automáticos. Também protege contra o
  // usuário alternando abas repetidamente, já que cada troca dispara o
  // listener de visibilitychange.
  //
  // Com pregão aberto vale a pena ser frequente: agora que um lote de até
  // 20 tickers custa UMA requisição, 5 min consomem ~2.100 req/mês dos
  // 15.000 da cota gratuita. Fora do pregão a ação não muda de preço, e
  // os 30 min valem só para a cripto, que negocia 24/7 e vem do CoinGecko
  // (limite por minuto, não mensal) — mantendo a cadência que já existia.
  const SYNC_GAP_OPEN_MS = 5 * 60 * 1000;
  const SYNC_GAP_CLOSED_MS = 30 * 60 * 1000;
  const lastSyncAttemptRef = useRef(0);
  // Última sessão encerrada para a qual já buscamos o preço de fechamento.
  const closingSyncedRef = useRef<string | null>(null);

  const syncPrices = useCallback(async (force = false) => {
    if (isSyncingRef.current) return;

    const marketOpen = isB3Open();
    const gap = marketOpen ? SYNC_GAP_OPEN_MS : SYNC_GAP_CLOSED_MS;
    if (!force && Date.now() - lastSyncAttemptRef.current < gap) return;
    lastSyncAttemptRef.current = Date.now();

    const currentAssets = assetsRef.current;
    const currentUser = userRef.current;

    // Filtra ativos elegíveis: modo 'auto' (ou sem definição = auto por padrão)
    const eligible = currentAssets.filter(
      a => (a.priceMode ?? 'auto') === 'auto' && !a.isArchived
    );

    // Fora do pregão a cotação da B3 é sempre a do fechamento: buscar de
    // novo gasta cota e não muda nada na tela. A cripto NÃO entra nessa
    // regra — negocia 24/7 e tem fonte e limites próprios.
    //
    // A exceção é o sync de recuperação: ao abrir o app com o mercado
    // fechado precisamos de UMA busca para pegar o fechamento do dia. A
    // chave da sessão garante que ela aconteça uma vez só, e não a cada
    // 30 min durante todo o fim de semana.
    const closedSession = lastClosedSessionKey();
    const needsClosingSync = closedSession !== null && closingSyncedRef.current !== closedSession;
    const includeB3 = force || marketOpen || needsClosingSync;

    const toSync = includeB3 ? eligible : eligible.filter(a => isCryptoTicker(a.ticker));

    if (toSync.length === 0) return;

    isSyncingRef.current = true;
    setIsSyncingPrices(true);
    try {
      const { fetchAssetPrices } = await import('@/lib/brapi');
      const tickers = toSync.map(a => a.ticker);

      // forceRefresh=true: invalida cache e busca preços frescos da API
      const prices = await fetchAssetPrices(tickers, true);

      let updatedCount = 0;
      // Tickers elegíveis que voltaram sem cotação. Antes isso era só um
      // console.warn e o aviso ao usuário dependia de a busca falhar para
      // TODOS os tickers — o que praticamente nunca acontece, porque as
      // criptos vêm de outra fonte (CoinGecko) e quase sempre respondem.
      // Resultado: uma falha em 17 de 19 ativos passava calada, e a UI
      // ainda dizia "atualizado agora" com valores de horas antes.
      const stale: string[] = [];
      // Tickers que voltaram com preço agora — alimentam o registro de
      // frescor, que decide se vale ou não incomodar o usuário depois.
      const fresh: string[] = [];

      for (const asset of toSync) {
        const cleanTicker = asset.ticker.toUpperCase().replace(/\.SA$/i, '').replace(/F$/, '');
        const price = prices.get(cleanTicker);
        if (price == null) {
          stale.push(asset.ticker);
          continue;
        }
        updatedCount++;
        fresh.push(asset.ticker);

        // Calcula novo currentValue:
        // - Com quantity: qty × price (mais preciso)
        // - Sem quantity mas com customPrice anterior: aplica variação percentual
        // - Sem dados anteriores: mantém currentValue existente
        let newCurrentValue: number;
        if (asset.quantity && asset.quantity > 0) {
          newCurrentValue = asset.quantity * price;
        } else if (asset.customPrice && asset.customPrice > 0 && asset.currentValue && asset.currentValue > 0) {
          const ratio = price / asset.customPrice;
          newCurrentValue = asset.currentValue * ratio;
        } else {
          newCurrentValue = asset.currentValue ?? 0;
        }

        // Atualiza estado local (usando functional update para evitar stale state)
        setAssets(prev => prev.map(a =>
          a.id === asset.id
            ? { ...a, customPrice: price, currentValue: newCurrentValue, updatedAt: new Date().toISOString() }
            : a
        ));

        // Persiste no banco
        if (currentUser) {
          supabase.from('assets').update({
            custom_price: price,
            current_value: newCurrentValue,
            updated_at: new Date().toISOString(),
          }).eq('id', asset.id).eq('user_id', currentUser.id)
            .then(({ error }) => { if (error) reportSyncError(`syncPrices update (${asset.ticker})`, error); });
        }
      }

      // Marca a sessão encerrada como já buscada assim que a tentativa
      // com B3 acontece — inclusive se algum ticker falhou. Marcar só no
      // sucesso total faria o app repetir a busca de 30 em 30 min a noite
      // toda por causa de um único papel problemático; o banner já avisa
      // o usuário sobre ele.
      if (includeB3 && closedSession !== null) closingSyncedRef.current = closedSession;

      // Uma escrita só no storage, em vez de uma por ativo.
      markPriceFresh(fresh);

      // Nem toda falha vira aviso na tela. Um ativo que não voltou nesta
      // rodada mas tem cotação de minutos atrás não representa problema
      // nenhum para quem só acompanha a carteira — e um banner a cada
      // oscilação da API ensina o usuário a ignorar o aviso, inclusive
      // quando ele importa. Só passa daqui o que está velho de verdade.
      //
      // O console.warn dentro de reportStaleQuotes continua registrando
      // TODAS as falhas, então o diagnóstico não se perde.
      const worthWarning = selectStaleEnoughToWarn(stale);

      // Preserva avisos de tickers que NÃO foram tentados nesta rodada:
      // sem isso, uma sync só de cripto (mercado fechado) apagaria um
      // alerta legítimo da B3.
      reportStaleQuotes(mergeStaleTickers(worthWarning, tickers));

      // Só marca como sincronizado quando TODOS os ativos tentados nesta
      // rodada atualizaram.
      // Numa sync parcial o horário anterior continua valendo — é a
      // informação honesta: nem tudo na tela é daquele momento. O banner
      // diz quais ativos ficaram para trás.
      if (updatedCount > 0 && stale.length === 0) setLastPriceSyncAt(new Date());
    } catch (err) {
      // Falha geral (rede, import dinâmico, proxy fora): nada atualizou.
      console.error('syncPrices error:', err);
      // Tudo que foi tentado agora está sem cotação; avisos de tickers de
      // fora desta rodada continuam valendo.
      const attempted = toSync.map(a => a.ticker);
      reportStaleQuotes(mergeStaleTickers(selectStaleEnoughToWarn(attempted), attempted));
    } finally {
      isSyncingRef.current = false;
      setIsSyncingPrices(false);
    }
  // Deps vazias: usa apenas refs para evitar stale closure
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // O timer dispara a cada 5 minutos, mas quem decide se há trabalho a
  // fazer é o `syncPrices`: ele respeita a cadência do momento (5 min com
  // pregão aberto, 30 min fora) e ignora a B3 quando o mercado está
  // fechado. Disparar o timer com frequência é de graça — só vira
  // requisição quando o gate deixa passar.
  //
  // O raciocínio antigo (30 min fixos para não estourar a cota) partia de
  // uma requisição POR TICKER. Com lote de até 20 tickers por chamada,
  // um sync inteiro custa 1 requisição, e 5 min durante o pregão somam
  // ~2.100 req/mês — bem dentro dos 15.000 do plano gratuito.
  // Ver `handleVisibility` abaixo para a atualização ao voltar o foco.
  useEffect(() => {
    if (!dbSynced) return;
    // Roda imediatamente ao abrir o app (após dbSynced)
    syncPrices();
    const interval = setInterval(syncPrices, 5 * 60 * 1000);
    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbSynced]);

  // `setInterval` é pausado/throttled pelo navegador quando a aba fica em
  // segundo plano (e suspenso quase totalmente em PWAs instaladas ao sair
  // do app) — por isso o timer sozinho não é confiável: o usuário
  // volta ao app horas depois e vê preços desatualizados até fazer algo
  // manual. Complementa o timer sincronizando também quando a aba volta a
  // ficar visível, que é o momento em que o usuário de fato está olhando
  // para a tela.
  useEffect(() => {
    if (!dbSynced) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncPrices();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbSynced]);

  const activeGoal = useMemo(() =>
    goals.find(g => g.strategyId === activeStrategyId) ?? null,
  [goals, activeStrategyId]);

  const contextValue = useMemo(() => ({
    hasCompletedOnboarding,
    completeOnboarding,
    strategies,
    activeStrategyId,
    activeStrategy,
    assets,
    activeAssets,
    transactions,
    snapshots,
    sellTaxRecords,
    dbSynced,
    createStrategy,
    updateStrategy,
    deleteStrategy,
    setActiveStrategy,
    addCategory,
    updateCategory,
    deleteCategory,
    addAsset,
    updateAsset,
    deleteAsset,
    addTransaction,
    deleteTransaction,
    updateTransaction,
    saveSnapshot,
    addSellTaxRecord,
    updateSellTaxRecord,
    darfPayments,
    addDarfPayment,
    removeDarfPayments,
    goals,
    activeGoal,
    addGoal,
    updateGoal,
    deleteGoal,
    syncPrices,
    isSyncingPrices,
    lastPriceSyncAt,
    importData,
  }), [
    hasCompletedOnboarding,
    completeOnboarding,
    strategies,
    activeStrategyId,
    activeStrategy,
    assets,
    activeAssets,
    transactions,
    snapshots,
    sellTaxRecords,
    dbSynced,
    createStrategy,
    updateStrategy,
    deleteStrategy,
    setActiveStrategy,
    addCategory,
    updateCategory,
    deleteCategory,
    addAsset,
    updateAsset,
    deleteAsset,
    addTransaction,
    deleteTransaction,
    updateTransaction,
    saveSnapshot,
    addSellTaxRecord,
    updateSellTaxRecord,
    darfPayments,
    addDarfPayment,
    removeDarfPayments,
    goals,
    activeGoal,
    addGoal,
    updateGoal,
    deleteGoal,
    syncPrices,
    isSyncingPrices,
    lastPriceSyncAt,
    importData,
  ]);

  const isActuallyReady = useMemo(() => {
    if (!mounted) return false;
    // Se o usuário está logado, só libera quando o banco estiver sincronizado
    if (user && !dbSynced) return false;
    return true;
  }, [mounted, user, dbSynced]);

  return (
    <AppContext.Provider value={contextValue}>
      <div suppressHydrationWarning>
        {isActuallyReady ? children : (
          <div style={{ 
            minHeight: '100vh', 
            display: 'flex', 
            flexDirection: 'column',
            alignItems: 'center', 
            justifyContent: 'center', 
            background: '#0B0B14',
            gap: '24px'
          }}>
            <div style={{ 
              width: 48, 
              height: 48, 
              border: '3px solid rgba(139, 92, 246, 0.1)', 
              borderTopColor: '#8B5CF6', 
              borderRadius: '50%', 
              animation: 'spin 1s cubic-bezier(0.4, 0, 0.2, 1) infinite' 
            }} />
            <div style={{ textAlign: 'center' }}>
              <p style={{ 
                color: '#8B5CF6', 
                fontSize: '1.2rem', 
                fontWeight: 600,
                margin: '0 0 8px 0',
                letterSpacing: '-0.02em'
              }}>
                InvestMap
              </p>
              <p style={{ 
                color: '#64748B', 
                fontSize: '0.9rem',
                margin: 0
              }}>
                {user ? 'Sincronizando sua carteira...' : 'Carregando preferências...'}
              </p>
            </div>
          </div>
        )}
      </div>
      <style jsx global>{`
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </AppContext.Provider>
  );
}

export function useApp(): AppContextType {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
