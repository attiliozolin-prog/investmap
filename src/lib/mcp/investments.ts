/**
 * Ferramentas da parte Carteira. As contas seguem o modal de transação e a
 * importação da B3, para a posição ficar igual à lançada pelo app.
 */
import type { AssetType } from '../../types';
import { calculateTax, detectAssetType, detectAssetTypeFromTicker } from '../taxCalculator';
import {
  AlreadyExists, ToolError, normalize, parseDate, parseValue, requireText, todayIn,
} from './rules';
import type { AssetRow, FinanceRepo, PortfolioCategoryRow, SellRecordRow, TradeRow } from './repo';

type Args = Record<string, unknown>;

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: number | string | null | undefined) => (v == null ? 0 : Number(v));
export const tradeDay = (iso: string) => new Date(iso).toISOString().slice(0, 10);
export const CONNECTOR_NOTE = 'Conector Claude';

function parseQuantity(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new ToolError('"quantidade" precisa ser um número maior que zero.');
  }
  return v;
}

export const findAsset = (assets: AssetRow[], ticker: string) => {
  const q = normalize(ticker);
  return assets.find(a => normalize(a.ticker) === q) ?? assets.find(a => normalize(a.ticker) === q.replace(/f$/, ''));
};

const categoryName = (c: PortfolioCategoryRow) => `${c.class_name} / ${c.subclass_name}`;

function matchPortfolioCategory(wanted: unknown, categories: PortfolioCategoryRow[], ticker: string) {
  const list = categories.map(categoryName).join('; ');
  if (typeof wanted === 'string' && wanted.trim()) {
    const q = normalize(wanted);
    const found = categories.filter(c => normalize(c.subclass_name) === q || normalize(categoryName(c)) === q);
    if (found.length === 1) return found[0];
  }
  throw new ToolError(
    `"${ticker}" ainda não está na carteira. Para criar, pergunte à pessoa em qual categoria e informe ` +
    `"categoria_carteira" com uma destas: ${list || 'nenhuma (crie a estratégia no app)'}.`
  );
}

export async function listarInvestimentos(repo: FinanceRepo, args: Args) {
  const assets = await repo.assets();
  const categories = await repo.portfolioCategories();
  const catById = new Map(categories.map(c => [c.id, categoryName(c)]));
  const shape = (a: AssetRow) => ({
    ativo: a.ticker,
    categoria: catById.get(a.category_id),
    ...(a.quantity != null ? { quantidade: Number(a.quantity) } : {}),
    investido: round2(num(a.invested_value)),
    valor_atual: round2(num(a.current_value)),
    ...(a.is_archived ? { encerrado: true } : {}),
  });
  if (typeof args.ativo === 'string' && args.ativo.trim()) {
    const asset = findAsset(assets, args.ativo);
    if (!asset) throw new ToolError(`Não encontrei "${args.ativo}" na carteira.`);
    const trades = await repo.assetTrades(asset.id);
    return {
      ...shape(asset),
      operacoes: trades.map(t => ({
        id: t.id,
        operacao: t.type === 'buy' ? 'compra' : 'venda',
        data: tradeDay(t.date),
        valor: Number(t.value),
        ...(t.quantity != null ? { quantidade: Number(t.quantity) } : {}),
        ...(t.notes ? { observacao: t.notes } : {}),
      })),
    };
  }
  return { ativos: assets.map(shape), categorias_da_carteira: categories.map(categoryName) };
}

/** Valida uma compra ou venda e calcula o que muda, sem gravar nada. */
export async function planTrade(repo: FinanceRepo, args: Args, now: Date, newTickers = new Set<string>()) {
  const operation = args.operacao;
  if (operation !== 'compra' && operation !== 'venda') throw new ToolError('"operacao" precisa ser "compra" ou "venda".');
  const ticker = requireText(args.ativo, 'ativo', 60);
  const value = parseValue(args.valor);
  const quantity = parseQuantity(args.quantidade);
  const date = parseDate(args.data, 'data') ?? todayIn(now);
  const type: TradeRow['type'] = operation === 'compra' ? 'buy' : 'sell';
  const assets = await repo.assets();
  const categories = await repo.portfolioCategories();
  let asset = findAsset(assets, ticker);
  const isNew = !asset;

  if (!asset) {
    if (type === 'sell') throw new ToolError(`"${ticker}" não está na carteira, então não dá para lançar a venda.`);
    // Ativo que uma linha anterior do mesmo extrato já vai criar não precisa de categoria de novo.
    const category = newTickers.has(normalize(ticker)) && !args.categoria_carteira
      ? categories[0]
      : matchPortfolioCategory(args.categoria_carteira, categories, ticker);
    asset = {
      id: crypto.randomUUID(),
      strategy_id: category.strategy_id,
      category_id: category.id,
      ticker: ticker.toUpperCase(),
      info: '',
      invested_value: 0,
      current_value: 0,
      quantity: quantity ? 0 : null,
      avg_price: null,
      custom_price: null,
      price_mode: quantity ? 'auto' : 'manual',
      is_archived: false,
      created_at: `${date}T15:00:00.000Z`,
    };
  }
  if (asset.is_archived) throw new ToolError(`"${asset.ticker}" está encerrado na carteira. Reative pelo app antes.`);

  // Posição zerada que volta a ser comprada com quantidade continua controlada por quantidade.
  const hasQuantity = isNew
    ? !!quantity
    : num(asset.quantity) > 0 || (asset.quantity != null && !!quantity);
  if (hasQuantity && !quantity) {
    throw new ToolError(`"${asset.ticker}" é controlado por quantidade: informe "quantidade" (cotas ou ações).`);
  }
  if (!isNew) {
    const same = (await repo.assetTrades(asset.id)).find(t =>
      t.type === type && Number(t.value) === value && tradeDay(t.date) === date);
    if (same) {
      throw new AlreadyExists(
        `Já existe uma ${operation} de ${asset.ticker} de R$ ${value.toFixed(2)} em ${date}. ` +
        'O InvestMap não aceita duas iguais no mesmo dia.'
      );
    }
  }

  let invested = num(asset.invested_value);
  let current = num(asset.current_value);
  let qty = num(asset.quantity);
  const marketPrice = asset.custom_price != null ? Number(asset.custom_price) : undefined;
  let sellRecord: SellRecordRow | undefined;

  if (type === 'buy') {
    invested += value;
    if (hasQuantity) {
      qty += quantity!;
      current = qty * (marketPrice ?? value / quantity!);
    } else {
      current += value;
    }
  } else {
    let cost: number;
    if (hasQuantity) {
      if (quantity! > qty + 1e-6) throw new ToolError(`A carteira só tem ${qty} de ${asset.ticker}.`);
      cost = round2((invested / qty) * quantity!);
      qty = Math.max(0, qty - quantity!);
      invested -= cost;
      current = marketPrice ? qty * marketPrice : current - value;
    } else {
      if (args.custo === undefined) {
        throw new ToolError(`Para vender ${asset.ticker}, informe "custo": quanto foi aplicado na parte resgatada.`);
      }
      cost = parseValue(args.custo);
      const remaining = Math.max(0, current - value);
      invested = current > 0 ? invested * (remaining / current) : 0;
      current = remaining;
    }
    if ((hasQuantity && qty <= 1e-6) || (!hasQuantity && current <= 0.01)) {
      invested = 0; current = 0; qty = 0;
    }
    sellRecord = await buildSellRecord(repo, asset, categories, value, cost, date);
  }

  const after = {
    invested_value: round2(Math.max(0, invested)),
    current_value: round2(Math.max(0, current)),
    ...(hasQuantity ? { quantity: qty, avg_price: qty > 0 ? invested / qty : null } : {}),
  };
  const trade: TradeRow = {
    id: crypto.randomUUID(),
    asset_id: asset.id,
    type,
    value,
    quantity: quantity ?? null,
    price: quantity ? value / quantity : null,
    notes: typeof args.observacao === 'string' && args.observacao.trim()
      ? `${CONNECTOR_NOTE}: ${args.observacao.trim().slice(0, 300)}`
      : CONNECTOR_NOTE,
    date: `${date}T15:00:00.000Z`,
  };
  return { asset, isNew, trade, after, sellRecord, date, operation };
}

async function buildSellRecord(
  repo: FinanceRepo, asset: AssetRow, categories: PortfolioCategoryRow[],
  value: number, cost: number, date: string,
): Promise<SellRecordRow> {
  const category = categories.find(c => c.id === asset.category_id);
  const assetType: AssetType = category && category.subclass_name !== 'Importado da B3'
    ? detectAssetType(category.class_name, category.subclass_name, asset.ticker)
    : detectAssetTypeFromTicker(asset.ticker);
  const month = date.slice(0, 7);
  const records = await repo.sellRecords(month);
  if (records.some(r => r.asset_ticker === asset.ticker && r.sell_date === date)) {
    throw new ToolError(`Já há uma venda de ${asset.ticker} em ${date}. O InvestMap aceita uma por ativo por dia.`);
  }
  const monthlySales = assetType === 'acao' || assetType === 'crypto'
    ? records.filter(r => r.asset_type === assetType).reduce((s, r) => s + Number(r.sell_value), 0)
    : 0;
  const calc = calculateTax(assetType, value, cost, date, asset.created_at, monthlySales);
  const withheld = assetType === 'renda_fixa' || assetType === 'lci_lca';
  return {
    id: crypto.randomUUID(),
    asset_id: asset.id,
    asset_ticker: asset.ticker,
    sell_value: calc.sellValue,
    cost_basis: calc.costBasis,
    profit_loss: calc.profitLoss,
    asset_type: calc.assetType,
    tax_rate: calc.taxRate,
    tax_due: calc.taxDue,
    is_exempt: calc.isExempt,
    exempt_reason: calc.exemptReason ?? null,
    is_loss: calc.isLoss,
    loss_used_for_compensation: 0,
    tax_paid: withheld,
    tax_paid_at: withheld ? `${date}T15:00:00.000Z` : null,
    darf_period: calc.darfPeriod,
    notes: CONNECTOR_NOTE,
    sell_date: date,
  };
}

export async function lancarInvestimento(repo: FinanceRepo, args: Args, now: Date, newTickers?: Set<string>) {
  const plan = await planTrade(repo, args, now, newTickers);
  const { asset, isNew, trade, after, sellRecord } = plan;
  if (isNew) await repo.insertAsset({ ...asset, ...after });
  try {
    await repo.insertTrade(trade);
    if (sellRecord) await repo.insertSellRecord(sellRecord);
    if (!isNew) await repo.updateAsset(asset.id, after);
  } catch (err) {
    // Não deixa operação pela metade.
    if (sellRecord) await repo.removeSellRecord(sellRecord.id).catch(() => {});
    await repo.removeTrade(trade.id).catch(() => {});
    if (isNew) await repo.removeAsset(asset.id).catch(() => {});
    throw err;
  }
  return {
    lancado: {
      id: trade.id,
      operacao: plan.operation,
      ativo: asset.ticker,
      valor: Number(trade.value),
      data: plan.date,
      ...(trade.quantity != null ? { quantidade: Number(trade.quantity) } : {}),
    },
    ...(isNew ? { ativo_criado: true } : {}),
    posicao: {
      investido: after.invested_value,
      valor_atual: after.current_value,
      ...(after.quantity !== undefined ? { quantidade: after.quantity } : {}),
    },
    ...(sellRecord ? { imposto_estimado: Number(sellRecord.tax_due), lucro: round2(Number(sellRecord.profit_loss)) } : {}),
  };
}

/**
 * Desfaz uma operação feita pelo conector. Só quando a conta volta exata; o
 * resto se ajusta pelo app.
 */
export async function apagarInvestimento(repo: FinanceRepo, args: Args) {
  const trade = await repo.trade(requireText(args.id, 'id', 80));
  if (!trade) throw new ToolError('Não encontrei essa operação. Use listar_investimentos com o ativo.');
  const asset = (await repo.assets()).find(a => a.id === trade.asset_id);
  if (!asset) throw new ToolError('Não encontrei o ativo dessa operação.');

  const byApp = 'Ajuste pelo app, na tela do ativo.';
  if (!trade.notes?.startsWith(CONNECTOR_NOTE)) {
    throw new ToolError(`Só desfaço operações que eu mesmo lancei. ${byApp}`);
  }
  const later = (await repo.assetTrades(asset.id)).filter(t => t.id !== trade.id
    && new Date(t.date).getTime() >= new Date(trade.date).getTime());
  if (later.some(t => t.type === 'sell') || (trade.type === 'sell' && later.length)) {
    throw new ToolError(`Há operações depois desta em ${asset.ticker}, e desfazer mudaria o custo. ${byApp}`);
  }

  const value = Number(trade.value);
  const quantity = trade.quantity != null ? Number(trade.quantity) : undefined;
  const hasQuantity = asset.quantity != null && quantity !== undefined;
  const marketPrice = asset.custom_price != null ? Number(asset.custom_price) : undefined;
  let invested = num(asset.invested_value);
  let current = num(asset.current_value);
  let qty = num(asset.quantity);
  let sellRecord: SellRecordRow | undefined;

  if (trade.type === 'buy') {
    invested -= value;
    if (hasQuantity) qty -= quantity!;
    current = hasQuantity && marketPrice ? qty * marketPrice : current - value;
  } else {
    const day = tradeDay(trade.date);
    sellRecord = (await repo.sellRecords(day.slice(0, 7)))
      .find(r => r.asset_id === asset.id && r.sell_date === day && Number(r.sell_value) === value);
    if (!sellRecord || !hasQuantity) throw new ToolError(`Não dá para desfazer essa venda com exatidão. ${byApp}`);
    if (sellRecord.tax_paid) throw new ToolError(`O imposto dessa venda já está marcado como pago. ${byApp}`);
    invested += Number(sellRecord.cost_basis);
    qty += quantity!;
    current = marketPrice ? qty * marketPrice : current + value;
  }

  const summary = {
    operacao: trade.type === 'buy' ? 'compra' : 'venda',
    ativo: asset.ticker, valor: value, data: tradeDay(trade.date),
    ...(quantity !== undefined ? { quantidade: quantity } : {}),
  };
  if (args.confirmado !== true) {
    return {
      nada_foi_apagado: true,
      operacao: summary,
      proximo_passo: 'Mostre à pessoa. Só repita com confirmado=true depois que ela disser que é para apagar.',
    };
  }
  await repo.trashPut('investimento', { resumo: summary, trade, sellRecord: sellRecord ?? null, assetBefore: asset });
  await repo.removeTrade(trade.id);
  if (sellRecord) await repo.removeSellRecord(sellRecord.id);
  qty = Math.max(0, qty);
  invested = round2(Math.max(0, invested));
  await repo.updateAsset(asset.id, {
    invested_value: invested,
    current_value: round2(Math.max(0, current)),
    ...(hasQuantity ? { quantity: qty, avg_price: qty > 0 ? invested / qty : null } : {}),
  });
  return { apagado: summary };
}
