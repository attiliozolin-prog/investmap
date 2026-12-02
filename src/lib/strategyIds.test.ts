import { describe, it, expect } from 'vitest';
import type { Asset, Strategy } from '@/types';
import { DEFAULT_STRATEGY_ID, ownStrategyIds } from './strategyIds';

const strat = (id: string, catIds: string[]): Strategy => ({
  id, name: 'Minha Carteira', description: '', deviationTolerance: 3,
  categories: catIds.map(c => ({ id: c, strategyId: id, className: 'Renda Fixa', subclassName: 'Renda Fixa', targetPercent: 50 })),
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
});
const asset = (strategyId: string, categoryId: string): Asset =>
  ({ id: 'a1', strategyId, categoryId, ticker: 'IVVB11', info: '', investedValue: 1, currentValue: 1, updatedAt: '2026-01-01T00:00:00.000Z' });

describe('ownStrategyIds', () => {
  it('troca o id da estratégia de exemplo e das categorias dela', () => {
    let n = 0;
    const r = ownStrategyIds([strat(DEFAULT_STRATEGY_ID, ['cat-1', 'cat-2'])], [asset(DEFAULT_STRATEGY_ID, 'cat-2')], () => `novo-${++n}`);
    expect(r.strategies[0].id).toBe('novo-1');
    expect(r.strategies[0].categories.map(c => [c.id, c.strategyId])).toEqual([['novo-2', 'novo-1'], ['novo-3', 'novo-1']]);
    expect(r.assets[0]).toMatchObject({ strategyId: 'novo-1', categoryId: 'novo-3' });
    expect(r.idMap).toEqual({ [DEFAULT_STRATEGY_ID]: 'novo-1' });
  });

  it('não mexe em estratégias e ativos que já têm id próprio', () => {
    const s = [strat('abc', ['x'])];
    const a = [asset('abc', 'x')];
    const r = ownStrategyIds(s, a, () => 'nunca');
    expect(r.strategies).toBe(s);
    expect(r.assets).toBe(a);
    expect(r.idMap).toEqual({});
  });
});
