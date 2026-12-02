import type { Asset, Strategy } from '@/types';
import { generateId } from '@/lib/calculations';

/**
 * Id da estratégia de exemplo que o app mostra antes do onboarding.
 *
 * Ele serve só na tela, antes de qualquer gravação. No banco, o id da
 * estratégia é chave primária e vale para todas as contas, então se duas
 * contas gravassem "default-strategy", a segunda não conseguiria salvar a
 * própria carteira. Antes de gravar, a estratégia de exemplo ganha um id só
 * dela (ver ownStrategyIds).
 */
export const DEFAULT_STRATEGY_ID = 'default-strategy';

/**
 * Troca o id da estratégia de exemplo (e os ids fixos das categorias dela)
 * por ids novos e únicos, ajustando os ativos que apontam para elas.
 * Estratégias com id próprio passam sem mudança.
 */
export function ownStrategyIds(
  strategies: Strategy[],
  assets: Asset[],
  newId: () => string = generateId,
): { strategies: Strategy[]; assets: Asset[]; idMap: Record<string, string> } {
  const def = strategies.find(s => s.id === DEFAULT_STRATEGY_ID);
  if (!def) return { strategies, assets, idMap: {} };

  const sid = newId();
  const catMap: Record<string, string> = {};
  def.categories.forEach(c => { catMap[c.id] = newId(); });

  return {
    strategies: strategies.map(s => s.id !== DEFAULT_STRATEGY_ID ? s : {
      ...s,
      id: sid,
      categories: s.categories.map(c => ({ ...c, id: catMap[c.id], strategyId: sid })),
    }),
    assets: assets.map(a => a.strategyId !== DEFAULT_STRATEGY_ID ? a : {
      ...a,
      strategyId: sid,
      categoryId: catMap[a.categoryId] ?? a.categoryId,
    }),
    idMap: { [DEFAULT_STRATEGY_ID]: sid },
  };
}
